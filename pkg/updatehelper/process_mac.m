// Process and filesystem primitives for the unprivileged update supervisor.
// The only executable paths are inside verified bundles. No shell or global jobs.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <sys/event.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern int32_t bloods_update_identity(const uint8_t *, uint64_t, const uint8_t *, uint64_t,
                                   const uint8_t *, uint64_t, uint64_t);
extern int32_t bloods_update_helper_identity(const uint8_t *, uint64_t, const uint8_t *, uint64_t);

#define BYTES(s) (const uint8_t *)(s).UTF8String, (uint64_t)[(s) lengthOfBytesUsingEncoding:NSUTF8StringEncoding]
static NSString *string(const uint8_t *p, uint64_t n) {
    if (!p || !n || n >= PATH_MAX || memchr(p, 0, n)) return nil;
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding];
}

static BOOL absolute(NSString *p) {
    if (![p hasPrefix:@"/"] || [p hasSuffix:@"/"] || [p containsString:@"//"] ||
        [p.pathComponents containsObject:@"."] || [p.pathComponents containsObject:@".."]) return NO;
    // Foundation strips /private from some canonical Darwin paths.
    char resolved[PATH_MAX];
    if (realpath(p.fileSystemRepresentation,resolved))
        return !strcmp(resolved,p.fileSystemRepresentation);
    if (errno != ENOENT) return NO;
    NSString *parentPath = p.stringByDeletingLastPathComponent;
    return realpath(parentPath.fileSystemRepresentation,resolved) &&
        !strcmp(resolved,parentPath.fileSystemRepresentation);
}

static BOOL component(NSString *p) {
    return p.length && [p isEqual:p.lastPathComponent] && ![p isEqual:@"."] && ![p isEqual:@".."];
}

static BOOL same(int fd, NSString *p) {
    struct stat a, b;
    return fd >= 0 && p && fstat(fd, &a) == 0 && lstat(p.fileSystemRepresentation, &b) == 0 &&
        a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

static int lockPath(NSString *path, BOOL directory, BOOL personal) {
    if (!absolute(path)) return -1;
    int flags = O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK | (directory ? O_DIRECTORY : 0);
    int fd = open(path.fileSystemRepresentation, flags | O_RDONLY);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) || (directory ? !S_ISDIR(st.st_mode) : !S_ISREG(st.st_mode) || st.st_nlink != 1) ||
        (personal && (st.st_uid != geteuid() || (st.st_mode & 077))) ||
        flock(fd, LOCK_EX | LOCK_NB) || !same(fd, path)) {
        close(fd);
        return -1;
    }
    return fd;
}

// Require the app to choose an existing private parent. Never chmod existing paths.
int32_t bloods_update_lock(const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSString *path = string(p,n);
        if (!absolute(path)) return -1;
        int parent = open(path.stringByDeletingLastPathComponent.fileSystemRepresentation,
                          O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW_ANY);
        if (parent < 0) return -1;
        struct stat st;
        BOOL ok = !fstat(parent,&st) && st.st_uid == geteuid() && !(st.st_mode & 077);
        if (ok && mkdirat(parent,path.lastPathComponent.fileSystemRepresentation,0700)) ok = errno == EEXIST;
        if (ok) ok = !fsync(parent);
        close(parent);
        return ok ? lockPath(path, YES, YES) : -1;
    }
}

void bloods_update_close(int32_t fd) { if (fd >= 0) close(fd); }

static int exchange(NSString *a, NSString *b, int left, int right) {
    if (!absolute(a) || !absolute(b) || !same(left,a) || !same(right,b)) return 0;
    int ad = open(a.stringByDeletingLastPathComponent.fileSystemRepresentation, O_DIRECTORY|O_NOFOLLOW_ANY|O_CLOEXEC);
    int bd = open(b.stringByDeletingLastPathComponent.fileSystemRepresentation, O_DIRECTORY|O_NOFOLLOW_ANY|O_CLOEXEC);
    int result = 0;
    if (ad >= 0 && bd >= 0 && !renameatx_np(ad,a.lastPathComponent.fileSystemRepresentation,
            bd,b.lastPathComponent.fileSystemRepresentation,RENAME_SWAP|RENAME_NOFOLLOW_ANY)) {
        // A post-swap error is ambiguous; never blindly swap a second time.
        result = !fsync(ad) && !fsync(bd) && same(left,b) && same(right,a) ? 1 : -1;
    }
    if (ad >= 0) close(ad);
    if (bd >= 0) close(bd);
    return result;
}

static int64_t millis(void) { return (int64_t)(clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000000); }

static BOOL transfer(int fd, void *bytes, size_t count, BOOL sending, int64_t deadline) {
    int yes = 1;
    if (setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof yes)) return NO;
    while (count) {
        int64_t left = deadline - millis();
        if (left <= 0) return NO;
        struct pollfd p = {fd, sending ? POLLOUT : POLLIN, 0};
        int ready = poll(&p,1,(int)left);
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0) return NO;
        ssize_t n = sending ? send(fd,bytes,count,MSG_DONTWAIT) : recv(fd,bytes,count,MSG_DONTWAIT);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n <= 0) return NO;
        bytes = (uint8_t *)bytes + n;
        count -= (size_t)n;
    }
    return YES;
}

static BOOL signalByte(int fd, char value) { return transfer(fd,&value,1,YES,millis()+3000); }
static BOOL expectByte(int fd, char expected, int ms) {
    char c = 0;
    return transfer(fd,&c,1,NO,millis()+ms) && c == expected;
}

enum { Control = 3, StoreLock = 4 };

// Anonymous inherited socket, no named endpoint or reusable health credential.
static int spawnPeer(NSString *binary, const char *mode, int lock, pid_t *child) {
    int pair[2];
    if (!absolute(binary) || socketpair(AF_UNIX,SOCK_STREAM,0,pair)) return -1;
    if (fcntl(pair[0],F_SETFD,FD_CLOEXEC) || fcntl(pair[1],F_SETFD,FD_CLOEXEC)) {
        close(pair[0]); close(pair[1]); return -1;
    }
    int socketCopy = fcntl(pair[1],F_DUPFD_CLOEXEC,10);
    int lockCopy = lock < 0 ? -1 : fcntl(lock,F_DUPFD_CLOEXEC,10);
    posix_spawnattr_t attr;
    posix_spawn_file_actions_t actions;
    BOOL initialized = !posix_spawnattr_init(&attr);
    BOOL files = !posix_spawn_file_actions_init(&actions);
    BOOL ok = initialized && files && socketCopy >= 0 &&
        !posix_spawnattr_setflags(&attr,POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSID) &&
        !posix_spawn_file_actions_adddup2(&actions,socketCopy,Control) &&
        (lock < 0 || (lockCopy >= 0 && !posix_spawn_file_actions_adddup2(&actions,lockCopy,StoreLock)));
    for (int i = 0; ok && i < 3; i++)
        ok = !posix_spawn_file_actions_addopen(&actions,i,"/dev/null",i ? O_WRONLY : O_RDONLY,0);
    char *args[] = {(char *)binary.fileSystemRepresentation,(char *)mode,NULL};
    NSString *home = [@"HOME=" stringByAppendingString:NSHomeDirectory()];
    NSString *temp = [@"TMPDIR=" stringByAppendingString:NSTemporaryDirectory()];
    char *environment[] = {"PATH=/usr/bin:/bin:/usr/sbin:/sbin",(char *)home.UTF8String,(char *)temp.UTF8String,NULL};
    if (ok) ok = !posix_spawn(child,args[0],&actions,&attr,args,environment);
    if (initialized) posix_spawnattr_destroy(&attr);
    if (files) posix_spawn_file_actions_destroy(&actions);
    close(pair[1]);
    if (socketCopy >= 0) close(socketCopy);
    if (lockCopy >= 0) close(lockCopy);
    if (!ok) { close(pair[0]); return -1; }
    return pair[0];
}

static NSString *executable(NSString *app) {
    NSURL *url = [NSURL fileURLWithPath:[app stringByAppendingPathComponent:@"Contents/Info.plist"]];
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:url error:nil];
    NSString *exe = info[@"CFBundleExecutable"];
    if (![exe isKindOfClass:NSString.class] || !component(exe)) return nil;
    return [app stringByAppendingPathComponent:[@"Contents/MacOS" stringByAppendingPathComponent:exe]];
}

static NSString *helper(NSString *app) {
    return [app stringByAppendingPathComponent:@"Contents/Helpers/BloodUpdater"];
}

static BOOL runningMatches(pid_t pid, NSString *binary) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (pid <= 1 || !absolute(binary) || proc_pidpath(pid,path,sizeof path) <= 0 ||
        strcmp(path,binary.fileSystemRepresentation)) return NO;
    SecCodeRef running = NULL;
    SecStaticCodeRef disk = NULL;
    CFDictionaryRef a = NULL, b = NULL;
    NSDictionary *attrs = @{(__bridge NSString *)kSecGuestAttributePid:@(pid)};
    BOOL ok = !SecCodeCopyGuestWithAttributes(NULL,(__bridge CFDictionaryRef)attrs,0,&running) &&
        !SecCodeCheckValidity(running,kSecCSStrictValidate,NULL) &&
        !SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:binary],0,&disk) &&
        !SecCodeCopySigningInformation((SecStaticCodeRef)running,kSecCSSigningInformation,&a) &&
        !SecCodeCopySigningInformation(disk,kSecCSSigningInformation,&b);
    NSDictionary *live = CFBridgingRelease(a);
    NSDictionary *file = CFBridgingRelease(b);
    if (running) CFRelease(running);
    if (disk) CFRelease(disk);
    NSString *key = (__bridge NSString *)kSecCodeInfoUnique;
    return ok && [live[key] isEqual:file[key]];
}

int32_t bloods_update_current(const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSString *app = string(p,n);
        return absolute(app) && runningMatches(getpid(),executable(app));
    }
}

int32_t bloods_update_image(const uint8_t *p, uint64_t n, uint8_t *out, uint64_t count) {
    @autoreleasepool {
        NSString *app = string(p,n);
        if (!absolute(app) || !out || count != 20) return 0;
        SecStaticCodeRef disk = NULL;
        CFDictionaryRef info = NULL;
        NSURL *url = [NSURL fileURLWithPath:app isDirectory:YES];
        if (SecStaticCodeCreateWithPath((__bridge CFURLRef)url,0,&disk)) return 0;
        OSStatus status = SecCodeCopySigningInformation(disk,kSecCSSigningInformation,&info);
        CFRelease(disk);
        NSDictionary *dict = CFBridgingRelease(info);
        NSData *hash = dict[(__bridge NSString *)kSecCodeInfoUnique];
        if (status || ![hash isKindOfClass:NSData.class] || hash.length != count) return 0;
        memcpy(out,hash.bytes,count);
        return 1;
    }
}

int32_t bloods_update_version(const uint8_t *p, uint64_t n, const uint8_t *v, uint64_t vn) {
    @autoreleasepool {
        NSString *app = string(p,n), *version = string(v,vn);
        if (!absolute(app) || !version) return 0;
        NSURL *url = [NSURL fileURLWithPath:[app stringByAppendingPathComponent:@"Contents/Info.plist"]];
        NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:url error:nil];
        return [info[@"CFBundleShortVersionString"] isEqual:version] &&
            [info[@"LSMinimumSystemVersion"] isEqual:@"15.0"];
    }
}

// Remove only a known offer directory. Refuse symlinks, arbitrary descendants,
// paths outside the private store, and non-canonical names.
int32_t bloods_update_cleanup(const uint8_t *p, uint64_t n, const uint8_t *hash, uint64_t hn) {
    @autoreleasepool {
        NSString *root = string(p,n), *leaf = string(hash,hn);
        if (!absolute(root) || hn != 64 || !leaf ||
            [leaf rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"].invertedSet].location != NSNotFound)
            return 0;
        NSString *path = [root stringByAppendingPathComponent:leaf];
        struct stat st;
        if (lstat(path.fileSystemRepresentation,&st)) return errno == ENOENT;
        if (!S_ISDIR(st.st_mode) || st.st_uid != geteuid() || !absolute(path)) return 0;
        return [NSFileManager.defaultManager removeItemAtPath:path error:nil];
    }
}

// Retry a rejected or interrupted handoff from the authenticated ZIP only.
int32_t bloods_update_reset(const uint8_t *p, uint64_t n) {
    @autoreleasepool {
        NSString *dir = string(p,n);
        if (!absolute(dir) || dir.lastPathComponent.length != 64) return 0;
        NSString *dest = [dir stringByAppendingPathComponent:@"unpacked"];
        struct stat st;
        if (lstat(dest.fileSystemRepresentation,&st)) return errno == ENOENT;
        return S_ISDIR(st.st_mode) && st.st_uid == geteuid() && absolute(dest) &&
            [NSFileManager.defaultManager removeItemAtPath:dest error:nil];
    }
}

static void reapLater(pid_t child) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{
        while (waitpid(child,NULL,0) < 0 && errno == EINTR) {}
    });
}

// The signed old UI retains its lock until the helper confirms it inherited it.
int32_t bloods_update_handoff(const uint8_t *p, uint64_t n, const uint8_t *team, uint64_t tn,
                           int32_t lock, const uint8_t *ticket, uint64_t length) {
    @autoreleasepool {
        NSString *app = string(p,n);
        if (!absolute(app) || !runningMatches(getpid(),executable(app)) || !ticket || !length || length > 65536) return 0;
        NSString *tool = helper(app);
        if (bloods_update_helper_identity(BYTES(tool),team,tn) != 1) return 0;
        pid_t child = 0;
        int fd = spawnPeer(tool,"--blood-update-supervisor",lock,&child);
        if (fd < 0) return 0;
        int64_t limit = millis()+15000;
        BOOL ok = transfer(fd,&length,sizeof length,YES,limit) &&
            transfer(fd,(void *)ticket,length,YES,limit) && expectByte(fd,'R',60000) &&
            runningMatches(child,tool) && signalByte(fd,'G');
        close(fd);
        if (!ok) reapLater(child); // Allow the helper to journal an abort.
        return ok;
    }
}

uint64_t bloods_update_receive(uint8_t *bytes, uint64_t limit) {
    uint64_t n = 0;
    pid_t peer = 0;
    socklen_t len = sizeof peer;
    if (getsockopt(Control,SOL_LOCAL,LOCAL_PEERPID,&peer,&len) || peer != getppid()) return 0;
    int64_t end = millis()+15000;
    if (getppid() <= 1 || !transfer(Control,&n,sizeof n,NO,end) || !n || n > limit ||
        !transfer(Control,bytes,n,NO,end)) return 0;
    return n;
}

// All state below is process-local to a one-shot helper. No installation
// paths are taken from command-line arguments or a directory scan.
static int previous = -1, candidate = -1, profile = -1, oldCLI = -1, newCLI = -1;
static NSString *installed, *other;
static pid_t parent;
static int parentQueue = -1;

static int observeExit(pid_t pid) {
    int q = kqueue();
    if (q < 0) return -1;
    struct kevent ev;
    EV_SET(&ev,pid,EVFILT_PROC,EV_ADD|EV_ONESHOT,NOTE_EXIT,0,NULL);
    if (kevent(q,&ev,1,NULL,0,NULL)) { close(q); return -1; }
    return q;
}

static BOOL waitExit(int q, pid_t pid, int seconds) {
    struct kevent ev;
    struct timespec timeout = {seconds,0};
    return kevent(q,NULL,0,&ev,1,&timeout) == 1 && ev.ident == (uintptr_t)pid &&
        !(ev.flags & EV_ERROR) && (ev.fflags & NOTE_EXIT);
}

int32_t bloods_update_authorize(const uint8_t *p, uint64_t n, const uint8_t *s, uint64_t sn,
                             const uint8_t *r, uint64_t rn, const uint8_t *team, uint64_t tn,
                             const uint8_t *cli, uint64_t cn, const uint8_t *guard, uint64_t gn) {
    @autoreleasepool {
        installed = string(p,n);
        other = string(s,sn);
        NSString *root = string(r,rn);
        parent = getppid();
        if (!absolute(installed) || !absolute(other) || !absolute(root) ||
            ![other hasPrefix:[root stringByAppendingString:@"/"]] ||
            !same(StoreLock,root) || flock(StoreLock,LOCK_EX|LOCK_NB) ||
            !runningMatches(parent,executable(installed)) || !runningMatches(getpid(),helper(installed)) ||
            bloods_update_helper_identity(BYTES(helper(installed)),team,tn) != 1 ||
            bloods_update_helper_identity(BYTES(helper(other)),team,tn) != 1) return 0;
        previous = lockPath(installed,YES,NO);
        candidate = lockPath(other,YES,NO);
        struct stat a,b;
        if (previous < 0 || candidate < 0 || fstat(previous,&a) || fstat(candidate,&b) ||
            a.st_dev != b.st_dev || a.st_ino == b.st_ino ||
            access(installed.stringByDeletingLastPathComponent.fileSystemRepresentation,W_OK|X_OK) ||
            access(other.stringByDeletingLastPathComponent.fileSystemRepresentation,W_OK|X_OK)) return 0;
        if (cn) {
            NSString *leaf = string(cli,cn);
            if (!component(leaf)) return 0;
            NSString *rel = [@"Contents/MacOS" stringByAppendingPathComponent:leaf];
            oldCLI = lockPath([installed stringByAppendingPathComponent:rel],NO,NO);
            newCLI = lockPath([other stringByAppendingPathComponent:rel],NO,NO);
            if (oldCLI < 0 || newCLI < 0) return 0;
        }
        if (gn) {
            profile = lockPath(string(guard,gn),NO,YES);
            if (profile < 0) return 0;
        }
        parentQueue = observeExit(parent);
        return parentQueue >= 0 && getppid() == parent;
    }
}

int32_t bloods_update_wait(void) {
    if (parentQueue < 0 || !signalByte(Control,'R') || !expectByte(Control,'G',10000)) return 0;
    close(Control);
    return waitExit(parentQueue,parent,60);
}

int32_t bloods_update_exchange(int32_t restore) {
    @autoreleasepool {
        return exchange(installed,other,restore ? candidate : previous,restore ? previous : candidate);
    }
}

static int readyFD = -1;
static pid_t launched;

// Only the unreaped child just launched by this helper may be terminated.
static BOOL stopChild(pid_t child) {
    if (child <= 1) return NO;
    pid_t state = waitpid(child,NULL,WNOHANG);
    if (state == child) return YES;
    if (state != 0 || kill(child,SIGKILL)) return NO;
    return waitpid(child,NULL,0) == child;
}

void bloods_update_reap(int32_t fd, int32_t child) {
    close(fd);
    if (child <= 1) return;
    pid_t state;
    do { state = waitpid(child,NULL,WNOHANG); } while (state < 0 && errno == EINTR);
    if (state != 0) return;
    // Reap outside the request deadline. Only signal this unreaped child.
    (void)kill(child,SIGKILL);
    reapLater(child);
}

// Blood's synchronous DNS call runs in a short-lived instance of the same
// signed helper. Only the creating process owns this child and socket.
int32_t bloods_update_resolve(const uint8_t *p, uint64_t n, const uint8_t *team, uint64_t tn,
                           const uint8_t *host, uint64_t hn, int32_t *pair, uint64_t count) {
    @autoreleasepool {
        NSString *app = string(p,n);
        if (!absolute(app) || count != 2 || !hn || hn > 253 || !host || !pair) return 0;
        NSString *tool = helper(app);
        if (bloods_update_helper_identity(BYTES(tool),team,tn) != 1) return 0;
        pid_t child;
        int fd = spawnPeer(tool,"--blood-update-dns",-1,&child);
        if (fd < 0) return 0;
    // Never introduce a second timeout. A fresh socket must accept this
    // entire small request immediately or resolution fails closed.
    uint8_t request[sizeof hn + 253];
    memcpy(request,&hn,sizeof hn);
    memcpy(request+sizeof hn,host,hn);
    int yes = 1;
    if (setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof yes) ||
        send(fd,request,sizeof hn+hn,MSG_DONTWAIT) != (ssize_t)(sizeof hn+hn)) {
        bloods_update_reap(fd,child); return 0;
        }
        pair[0] = fd;
        pair[1] = child;
        return 1;
    }
}

int32_t bloods_update_answer(const uint8_t *data, uint64_t n) {
    return n && n < 4096 && transfer(Control,(void *)data,n,YES,millis()+1000);
}

int32_t bloods_update_read(int32_t fd, uint8_t *bytes, uint64_t n, int32_t ms) {
    if (!n || n > 4096 || ms < 0 || ms > 50) return -1;
    struct pollfd p = {fd,POLLIN,0};
    int rc = poll(&p,1,ms);
    if (!rc || (rc < 0 && errno == EINTR)) return -2;
    if (rc < 0) return -1;
    ssize_t got = recv(fd,bytes,n,MSG_DONTWAIT);
    return (got < 0 && (errno == EAGAIN || errno == EINTR)) ? -2 : (int32_t)got;
}

int32_t bloods_update_launch(uint64_t timeout_ms) {
    @autoreleasepool {
        if (!installed || timeout_ms < 1000 || timeout_ms > 300000) return -1;
        NSString *binary = executable(installed);
        readyFD = spawnPeer(binary,"--blood-update-health",-1,&launched);
        if (readyFD < 0) return 0;
        if (expectByte(readyFD,'H',(int)timeout_ms) && runningMatches(launched,binary)) return 1;
        close(readyFD);
        readyFD = -1;
        return stopChild(launched) ? 0 : -1;
    }
}

// The terminal receipt is durable. Retain all locks until the client has
// acknowledged commit, then explicitly allow conditional service recovery.
static int32_t releasePeer(int store) {
    if (readyFD < 0) return 0;
    if (!signalByte(readyFD,'C') || !expectByte(readyFD,'A',5000)) return 0;
    int locks[] = {previous,candidate,profile,oldCLI,newCLI,store};
    for (size_t i = 0; i < sizeof locks / sizeof *locks; ++i)
        if (locks[i] >= 0) close(locks[i]);
    BOOL sent = signalByte(readyFD,'U');
    close(readyFD);
    readyFD = -1;
    return sent;
}

int32_t bloods_update_commit(void) { return releasePeer(StoreLock); }

static BOOL healthExchange(void) {
    return signalByte(Control,'H') && expectByte(Control,'C',60000) &&
        signalByte(Control,'A') && expectByte(Control,'U',5000);
}

int32_t bloods_update_ack(const uint8_t *p, uint64_t n, const uint8_t *team, uint64_t tn) {
    @autoreleasepool {
        if (![NSProcessInfo.processInfo.arguments containsObject:@"--blood-update-health"]) return 0;
        // Claim the inherited socket before inspecting it. Even on failure,
        // never let another startup touch a potentially reused descriptor.
        static atomic_flag claimed = ATOMIC_FLAG_INIT;
        if (atomic_flag_test_and_set(&claimed)) return -1;
        NSString *app = string(p,n);
        if (!absolute(app)) return -1;
        NSString *tool = helper(app);
        pid_t peer = 0;
        socklen_t len = sizeof peer;
        if (getsockopt(Control,SOL_LOCAL,LOCAL_PEERPID,&peer,&len) || peer != getppid() ||
            !runningMatches(peer,tool) || bloods_update_helper_identity(BYTES(tool),team,tn) != 1) return -1;
        if (fcntl(Control,F_SETFD,FD_CLOEXEC)) return -1;
        BOOL ok = healthExchange();
        close(Control);
        // An authenticated peer can die after committing but before unlock
        // confirmation. Only the locked terminal receipt can resolve this.
        return ok ? 1 : 2;
    }
}
