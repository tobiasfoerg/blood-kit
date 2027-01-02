// Fail-closed macOS code identity verification for staged updates.
//
// This file is read-only: it inspects existing files and never signs, copies,
// launches, installs or modifies them. It intentionally uses no shell or
// subprocesses. Every malformed input, missing proof, unsupported platform or
// Security API error returns 0.
#if !__has_feature(objc_arc)
#error "pkg/updater/updatehelper/identity_mac.m requires -fobjc-arc"
#endif

#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/fat.h>
#include <mach-o/loader.h>
#include <mach/machine.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *const bloods_minimum_os_version = "15.0";

static uint32_t bloods_read_u32(const uint8_t *bytes, bool big_endian) {
    if (big_endian) {
        return ((uint32_t)bytes[0] << 24) | ((uint32_t)bytes[1] << 16) |
               ((uint32_t)bytes[2] << 8) | (uint32_t)bytes[3];
    }
    return (uint32_t)bytes[0] | ((uint32_t)bytes[1] << 8) |
           ((uint32_t)bytes[2] << 16) | ((uint32_t)bytes[3] << 24);
}

static uint64_t bloods_read_u64(const uint8_t *bytes, bool big_endian) {
    uint64_t high = (uint64_t)bloods_read_u32(bytes, big_endian);
    uint64_t low = (uint64_t)bloods_read_u32(bytes + 4, big_endian);
    return big_endian ? ((high << 32) | low) : ((low << 32) | high);
}

static uint32_t bloods_host_cpu_type(void) {
#if defined(__arm64__)
    return CPU_TYPE_ARM64;
#elif defined(__x86_64__)
    return CPU_TYPE_X86_64;
#else
    return 0;
#endif
}

static bool bloods_host_os_supported(void) {
    NSOperatingSystemVersion version = NSProcessInfo.processInfo.operatingSystemVersion;
    return version.majorVersion >= 15;
}

static bool bloods_minimum_os_supported(uint32_t packed) {
    uint32_t major = packed >> 16;
    uint32_t minor = (packed >> 8) & 0xffu;
    uint32_t patch = packed & 0xffu;
    if (major == 0) return false;
    NSOperatingSystemVersion host = NSProcessInfo.processInfo.operatingSystemVersion;
    uint64_t host_major = (uint64_t)host.majorVersion;
    uint64_t host_minor = (uint64_t)host.minorVersion;
    uint64_t host_patch = (uint64_t)host.patchVersion;
    if ((uint64_t)major != host_major) return (uint64_t)major < host_major;
    if ((uint64_t)minor != host_minor) return (uint64_t)minor < host_minor;
    return (uint64_t)patch <= host_patch;
}

static bool bloods_utf8_string(const uint8_t *bytes, uint64_t length,
                            NSString *__strong *out) {
    if (!bytes || length == 0 || length > (uint64_t)NSUIntegerMax) {
        return false;
    }
    if (memchr(bytes, '\0', (size_t)length) != NULL) return false;
    NSString *string = [[NSString alloc] initWithBytes:bytes
                                                length:(NSUInteger)length
                                              encoding:NSUTF8StringEncoding];
    if (!string) return false;
    NSData *round_trip = [string dataUsingEncoding:NSUTF8StringEncoding
                                allowLossyConversion:NO];
    if (!round_trip || round_trip.length != (NSUInteger)length ||
        memcmp(round_trip.bytes, bytes, (size_t)length) != 0) {
        return false;
    }
    if (out) *out = string;
    return true;
}

static bool bloods_path_input(const uint8_t *bytes, uint64_t length,
                           bool require_app_suffix, char path[PATH_MAX],
                           NSString *__strong *out_path) {
    if (!bytes || length == 0 || length >= (uint64_t)PATH_MAX ||
        length > (uint64_t)NSUIntegerMax) {
        return false;
    }
    if (bytes[0] != '/') return false;
    if (require_app_suffix) {
        if (length < 5 ||
            memcmp(bytes + (size_t)length - 4, ".app", 4) != 0) {
            return false;
        }
    }
    NSString *string = nil;
    if (!bloods_utf8_string(bytes, length, &string)) return false;
    if (!string.isAbsolutePath) return false;
    memcpy(path, bytes, (size_t)length);
    path[length] = '\0';
    if (out_path) *out_path = string;
    return true;
}

static bool bloods_valid_bundle_id(const uint8_t *bytes, uint64_t length) {
    if (!bytes || length == 0 || length > 255) return false;
    bool segment_has_character = false;
    for (uint64_t i = 0; i < length; i++) {
        uint8_t c = bytes[i];
        bool alpha_numeric = (c >= 'A' && c <= 'Z') ||
                             (c >= 'a' && c <= 'z') ||
                             (c >= '0' && c <= '9');
        if (alpha_numeric || c == '-') {
            segment_has_character = true;
        } else if (c == '.') {
            if (!segment_has_character || i + 1 >= length) return false;
            segment_has_character = false;
        } else {
            return false;
        }
    }
    return segment_has_character;
}

static bool bloods_valid_team_id(const uint8_t *bytes, uint64_t length) {
    if (!bytes || length != 10) return false;
    for (uint64_t i = 0; i < length; i++) {
        uint8_t c = bytes[i];
        if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) {
            return false;
        }
    }
    return true;
}

static bool bloods_valid_build(uint64_t build) {
    return build != 0 && build < 1000000000000000000ULL;
}

static bool bloods_join_path(const char *base, const char *name,
                          char out[PATH_MAX]) {
    size_t base_length = strlen(base);
    size_t name_length = strlen(name);
    if (base_length == 0 || name_length == 0 ||
        base_length >= (size_t)PATH_MAX || name_length >= (size_t)PATH_MAX) {
        return false;
    }
    if (base_length + name_length + 2 > (size_t)PATH_MAX) return false;
    memcpy(out, base, base_length);
    out[base_length] = '/';
    memcpy(out + base_length + 1, name, name_length);
    out[base_length + 1 + name_length] = '\0';
    return true;
}

static bool bloods_canonical_existing(const char *path, bool want_directory,
                                   bool want_regular) {
    char resolved[PATH_MAX];
    if (!realpath(path, resolved)) return false;
    if (strcmp(resolved, path) != 0) return false;
    struct stat status;
    if (lstat(path, &status) != 0) return false;
    if (S_ISLNK(status.st_mode)) return false;
    if (want_directory) return S_ISDIR(status.st_mode);
    if (want_regular) return S_ISREG(status.st_mode);
    return false;
}

static bool bloods_read_file(const char *path, size_t maximum,
                          uint8_t **out_bytes, size_t *out_length) {
    *out_bytes = NULL;
    *out_length = 0;
    int fd = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return false;
    struct stat before;
    if (fstat(fd, &before) != 0 || !S_ISREG(before.st_mode) ||
        before.st_size <= 0 || (uint64_t)before.st_size > (uint64_t)maximum ||
        (uint64_t)before.st_size > (uint64_t)SIZE_MAX) {
        close(fd);
        return false;
    }
    size_t length = (size_t)before.st_size;
    uint8_t *buffer = malloc(length);
    if (!buffer) {
        close(fd);
        return false;
    }
    size_t offset = 0;
    while (offset < length) {
        ssize_t count = read(fd, buffer + offset, length - offset);
        if (count < 0) {
            if (errno == EINTR) continue;
            free(buffer);
            close(fd);
            return false;
        }
        if (count == 0) break;
        offset += (size_t)count;
    }
    struct stat after;
    bool ok = offset == length && fstat(fd, &after) == 0 &&
              S_ISREG(after.st_mode) && after.st_size == before.st_size;
    close(fd);
    if (!ok) {
        free(buffer);
        return false;
    }
    *out_bytes = buffer;
    *out_length = length;
    return true;
}

static bool bloods_read_regular_prefix(const char *path, uint8_t out[4],
                                    size_t *out_count) {
    *out_count = 0;
    int fd = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return false;
    struct stat status;
    if (fstat(fd, &status) != 0 || !S_ISREG(status.st_mode)) {
        close(fd);
        return false;
    }
    size_t count = 0;
    while (count < 4) {
        ssize_t got = read(fd, out + count, 4 - count);
        if (got < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return false;
        }
        if (got == 0) break;
        count += (size_t)got;
    }
    close(fd);
    *out_count = count;
    return true;
}

static bool bloods_macho_magic(const uint8_t magic[4]) {
    uint32_t little = bloods_read_u32(magic, false);
    return little == MH_MAGIC || little == MH_CIGAM ||
           little == MH_MAGIC_64 || little == MH_CIGAM_64 ||
           little == FAT_MAGIC || little == FAT_CIGAM ||
           little == FAT_MAGIC_64 || little == FAT_CIGAM_64;
}

static bool bloods_validate_slice(const uint8_t *bytes, size_t length,
                               uint32_t expected_cpu, bool has_expected_cpu,
                               bool require_execute, bool *saw_host) {
    if (!bytes || length < 28) return false;
    uint32_t magic_little = bloods_read_u32(bytes, false);
    bool big_endian = false;
    bool is_64 = false;
    if (magic_little == MH_MAGIC) {
        big_endian = false;
        is_64 = false;
    } else if (magic_little == MH_MAGIC_64) {
        big_endian = false;
        is_64 = true;
    } else if (magic_little == MH_CIGAM) {
        big_endian = true;
        is_64 = false;
    } else if (magic_little == MH_CIGAM_64) {
        big_endian = true;
        is_64 = true;
    } else {
        return false;
    }
    size_t header_size = is_64 ? 32u : 28u;
    if (length < header_size) return false;
    uint32_t cpu_type = bloods_read_u32(bytes + 4, big_endian);
    uint32_t file_type = bloods_read_u32(bytes + 12, big_endian);
    uint32_t command_count = bloods_read_u32(bytes + 16, big_endian);
    uint32_t commands_size = bloods_read_u32(bytes + 20, big_endian);
    if (has_expected_cpu && cpu_type != expected_cpu) return false;
    if (cpu_type != CPU_TYPE_ARM64 && cpu_type != CPU_TYPE_X86_64) {
        return false;
    }
    if (require_execute && file_type != MH_EXECUTE) return false;
    if (command_count == 0 || command_count > 100000 || commands_size < 8) {
        return false;
    }
    uint64_t commands_end = (uint64_t)header_size + (uint64_t)commands_size;
    if (commands_end > (uint64_t)length) return false;
    uint64_t offset = (uint64_t)header_size;
    bool saw_version = false;
    bool saw_macos = false;
    bool saw_other_platform = false;
    uint32_t minimum_os = 0;
    for (uint32_t i = 0; i < command_count; i++) {
        if (offset + 8 > commands_end) return false;
        uint32_t command = bloods_read_u32(bytes + offset, big_endian);
        uint32_t command_size =
            bloods_read_u32(bytes + offset + 4, big_endian);
        if (command_size < 8 || (uint64_t)command_size > commands_end - offset) {
            return false;
        }
        if (command == LC_BUILD_VERSION) {
            if (command_size < 24) return false;
            uint32_t platform =
                bloods_read_u32(bytes + offset + 8, big_endian);
            uint32_t minos = bloods_read_u32(bytes + offset + 12, big_endian);
            if (platform == PLATFORM_MACOS) {
                saw_macos = true;
                saw_version = true;
                if (minos > minimum_os) minimum_os = minos;
            } else {
                saw_other_platform = true;
            }
        } else if (command == LC_VERSION_MIN_MACOSX) {
            if (command_size < 16) return false;
            uint32_t minos = bloods_read_u32(bytes + offset + 8, big_endian);
            saw_macos = true;
            saw_version = true;
            if (minos > minimum_os) minimum_os = minos;
        } else if (command == LC_VERSION_MIN_IPHONEOS ||
                   command == LC_VERSION_MIN_TVOS ||
                   command == LC_VERSION_MIN_WATCHOS) {
            saw_other_platform = true;
        }
        offset += (uint64_t)command_size;
    }
    if (offset != commands_end) return false;
    if (!saw_version || !saw_macos || saw_other_platform) return false;
    if (!bloods_minimum_os_supported(minimum_os)) return false;
    if (cpu_type == bloods_host_cpu_type()) *saw_host = true;
    return true;
}

static bool bloods_validate_macho_bytes(const uint8_t *bytes, size_t length,
                                     bool require_execute) {
    if (!bytes || length < 28) return false;
    uint32_t host_cpu = bloods_host_cpu_type();
    if (host_cpu == 0) return false;
    bool saw_host = false;
    uint32_t magic_big = bloods_read_u32(bytes, true);
    if (magic_big == FAT_MAGIC || magic_big == FAT_MAGIC_64) {
        bool is_64 = magic_big == FAT_MAGIC_64;
        uint32_t count = bloods_read_u32(bytes + 4, true);
        size_t entry_size = is_64 ? 32u : 20u;
        if (count == 0 || count > 64 ||
            8 + (uint64_t)count * (uint64_t)entry_size > (uint64_t)length) {
            return false;
        }
        for (uint32_t i = 0; i < count; i++) {
            const uint8_t *entry =
                bytes + 8 + (size_t)i * entry_size;
            uint32_t cpu_type = bloods_read_u32(entry, true);
            uint64_t slice_offset;
            uint64_t slice_size;
            if (is_64) {
                slice_offset = bloods_read_u64(entry + 8, true);
                slice_size = bloods_read_u64(entry + 16, true);
            } else {
                slice_offset = (uint64_t)bloods_read_u32(entry + 8, true);
                slice_size = (uint64_t)bloods_read_u32(entry + 12, true);
            }
            if (slice_offset > (uint64_t)length ||
                slice_size > (uint64_t)length - slice_offset ||
                slice_size < 28) {
                return false;
            }
            if (!bloods_validate_slice(bytes + (size_t)slice_offset,
                                    (size_t)slice_size, cpu_type, true,
                                    require_execute, &saw_host)) {
                return false;
            }
        }
        return saw_host;
    }
    uint32_t magic_little = bloods_read_u32(bytes, false);
    if (magic_little != MH_MAGIC && magic_little != MH_MAGIC_64 &&
        magic_little != MH_CIGAM && magic_little != MH_CIGAM_64) {
        return false;
    }
    if (!bloods_validate_slice(bytes, length, 0, false, require_execute,
                            &saw_host)) {
        return false;
    }
    return saw_host;
}

static bool bloods_validate_macho_file(const char *path, bool require_execute) {
    uint8_t *bytes = NULL;
    size_t length = 0;
    if (!bloods_read_file(path, (size_t)1024 * 1024 * 1024, &bytes, &length)) {
        return false;
    }
    bool valid = bloods_validate_macho_bytes(bytes, length, require_execute);
    free(bytes);
    return valid;
}

static NSString *bloods_requirement_text(NSString *identifier, NSString *team,
                                      bool require_notarized) {
    NSMutableString *text = [NSMutableString
        stringWithString:@"anchor apple generic"];
    if (identifier) {
        [text appendFormat:@" and identifier \"%@\"", identifier];
    }
    [text appendString:
        @" and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
         @" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"];
    [text appendFormat:@" and certificate leaf[subject.OU] = \"%@\"", team];
    if (require_notarized) [text appendString:@" and notarized"];
    return text;
}

static SecRequirementRef bloods_create_requirement(NSString *text) {
    SecRequirementRef requirement = NULL;
    OSStatus status = SecRequirementCreateWithString(
        (__bridge CFStringRef)text, kSecCSDefaultFlags, &requirement);
    if (status != errSecSuccess || !requirement) {
        if (requirement) CFRelease(requirement);
        return NULL;
    }
    return requirement;
}

static NSDictionary *bloods_copy_signing_info(SecStaticCodeRef code) {
    CFDictionaryRef information = NULL;
    OSStatus status = SecCodeCopySigningInformation(
        code, kSecCSSigningInformation, &information);
    if (status != errSecSuccess || !information) return nil;
    return (__bridge_transfer NSDictionary *)information;
}

static bool bloods_check_code(const char *path, bool is_directory,
                           SecRequirementRef requirement,
                           NSString *expected_identifier,
                           NSString *expected_team) {
    @autoreleasepool {
        NSString *path_string = [[NSString alloc]
            initWithBytes:path
                   length:strlen(path)
                 encoding:NSUTF8StringEncoding];
        if (!path_string) return false;
        NSURL *url = [NSURL fileURLWithPath:path_string
                               isDirectory:is_directory];
        if (!url || !url.isFileURL) return false;
        SecStaticCodeRef code = NULL;
        OSStatus status = SecStaticCodeCreateWithPath(
            (__bridge CFURLRef)url, kSecCSDefaultFlags, &code);
        if (status != errSecSuccess || !code) {
            if (code) CFRelease(code);
            return false;
        }
        bool valid = false;
        SecCSFlags flags = kSecCSCheckAllArchitectures |
                           kSecCSStrictValidate | kSecCSCheckNestedCode;
        if (SecStaticCodeCheckValidity(code, flags, requirement) ==
            errSecSuccess) {
            NSDictionary *information = bloods_copy_signing_info(code);
            if (information) {
                id identifier =
                    information[(__bridge NSString *)kSecCodeInfoIdentifier];
                id team =
                    information[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
                id timestamp =
                    information[(__bridge NSString *)kSecCodeInfoTimestamp];
                id flags_value =
                    information[(__bridge NSString *)kSecCodeInfoFlags];
                bool identifier_ok =
                    [identifier isKindOfClass:[NSString class]] &&
                    [(NSString *)identifier length] > 0 &&
                    (expected_identifier == nil ||
                     [(NSString *)identifier
                         isEqualToString:expected_identifier]);
                bool team_ok = [team isKindOfClass:[NSString class]] &&
                               [(NSString *)team isEqualToString:expected_team];
                bool timestamp_ok = [timestamp isKindOfClass:[NSDate class]];
                bool flags_ok = false;
                if ([flags_value isKindOfClass:[NSNumber class]]) {
                    uint64_t signature_flags =
                        [(NSNumber *)flags_value unsignedLongLongValue];
                    flags_ok =
                        (signature_flags & (uint64_t)kSecCodeSignatureRuntime) != 0 &&
                        (signature_flags & (uint64_t)kSecCodeSignatureAdhoc) == 0;
                }
                valid = identifier_ok && team_ok && timestamp_ok && flags_ok;
            }
        }
        CFRelease(code);
        return valid;
    }
}

static bool bloods_has_bundle_suffix(const char *name) {
    static const char *const suffixes[] = {
        ".app", ".framework", ".xpc", ".appex", ".bundle", ".plugin"
    };
    size_t length = strlen(name);
    for (size_t i = 0; i < sizeof(suffixes) / sizeof(suffixes[0]); i++) {
        size_t suffix_length = strlen(suffixes[i]);
        if (length >= suffix_length &&
            memcmp(name + length - suffix_length, suffixes[i],
                   suffix_length) == 0) {
            return true;
        }
    }
    return false;
}

static bool bloods_walk_nested(const char *directory_path,
                            SecRequirementRef nested_requirement,
                            NSString *team, const char *skip_file,
                            int depth) {
    if (depth > 64) return false;
    DIR *directory = opendir(directory_path);
    if (!directory) return false;
    bool ok = true;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(directory);
        if (!entry) {
            if (errno != 0) ok = false;
            break;
        }
        const char *name = entry->d_name;
        if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) continue;
        char child[PATH_MAX];
        if (!bloods_join_path(directory_path, name, child)) {
            ok = false;
            break;
        }
        struct stat status;
        if (lstat(child, &status) != 0) {
            ok = false;
            break;
        }
        if (S_ISLNK(status.st_mode)) continue;
        if (S_ISDIR(status.st_mode)) {
            if (bloods_has_bundle_suffix(name)) {
                if (!bloods_check_code(child, true, nested_requirement, nil,
                                    team)) {
                    ok = false;
                    break;
                }
            }
            if (!bloods_walk_nested(child, nested_requirement, team, skip_file,
                                 depth + 1)) {
                ok = false;
                break;
            }
        } else if (S_ISREG(status.st_mode)) {
            if (skip_file && strcmp(child, skip_file) == 0) continue;
            uint8_t magic[4];
            size_t count = 0;
            if (!bloods_read_regular_prefix(child, magic, &count)) {
                ok = false;
                break;
            }
            if (count < 4 || !bloods_macho_magic(magic)) continue;
            if (!bloods_validate_macho_file(child, false) ||
                !bloods_check_code(child, false, nested_requirement, nil, team)) {
                ok = false;
                break;
            }
        } else {
            ok = false;
            break;
        }
    }
    closedir(directory);
    return ok;
}

static bool bloods_executable_component(NSString *name, char out[PATH_MAX]) {
    if (![name isKindOfClass:[NSString class]] || name.length == 0 ||
        name.length > 255 || [name isEqualToString:@"."] ||
        [name isEqualToString:@".."] || [name hasPrefix:@"-"] ||
        [name hasPrefix:@"/"]) {
        return false;
    }
    NSData *data = [name dataUsingEncoding:NSUTF8StringEncoding
                         allowLossyConversion:NO];
    if (!data || data.length == 0 || data.length >= (NSUInteger)NAME_MAX) {
        return false;
    }
    const uint8_t *bytes = data.bytes;
    if (memchr(bytes, '/', (size_t)data.length) != NULL ||
        memchr(bytes, '\0', (size_t)data.length) != NULL) {
        return false;
    }
    for (NSUInteger i = 0; i < data.length; i++) {
        if (bytes[i] < 0x20 || bytes[i] == 0x7f) return false;
    }
    memcpy(out, bytes, (size_t)data.length);
    out[data.length] = '\0';
    return true;
}

static bool bloods_verify_helper(const uint8_t *path_bytes, uint64_t path_length,
                              const uint8_t *team_bytes,
                              uint64_t team_length);

static bool bloods_verify_app(const uint8_t *path_bytes, uint64_t path_length,
                           const uint8_t *bundle_bytes, uint64_t bundle_length,
                           const uint8_t *team_bytes, uint64_t team_length,
                           uint64_t build) {
    if (!path_bytes || !bundle_bytes || !team_bytes) return false;
    if (!bloods_valid_bundle_id(bundle_bytes, bundle_length) ||
        !bloods_valid_team_id(team_bytes, team_length) ||
        !bloods_valid_build(build)) {
        return false;
    }
    NSString *bundle = nil;
    NSString *team = nil;
    NSString *path = nil;
    char app_path[PATH_MAX];
    if (!bloods_utf8_string(bundle_bytes, bundle_length, &bundle) ||
        !bloods_utf8_string(team_bytes, team_length, &team) ||
        !bloods_path_input(path_bytes, path_length, true, app_path, &path)) {
        return false;
    }
    if (!bloods_host_os_supported()) return false;
    if (!bloods_canonical_existing(app_path, true, false)) return false;

    char contents_path[PATH_MAX];
    char info_path[PATH_MAX];
    char macos_path[PATH_MAX];
    char helpers_path[PATH_MAX];
    char helper_path[PATH_MAX];
    char executable_path[PATH_MAX];
    struct stat status;
    if (!bloods_join_path(app_path, "Contents", contents_path)) return false;
    if (lstat(contents_path, &status) != 0 || S_ISLNK(status.st_mode) ||
        !S_ISDIR(status.st_mode) ||
        !bloods_canonical_existing(contents_path, true, false)) {
        return false;
    }
    if (!bloods_join_path(contents_path, "Info.plist", info_path)) return false;
    if (!bloods_canonical_existing(info_path, false, true)) return false;
    if (!bloods_join_path(contents_path, "MacOS", macos_path)) return false;
    if (lstat(macos_path, &status) != 0 || S_ISLNK(status.st_mode) ||
        !S_ISDIR(status.st_mode) ||
        !bloods_canonical_existing(macos_path, true, false)) {
        return false;
    }
    if (!bloods_join_path(contents_path, "Helpers", helpers_path) ||
        lstat(helpers_path, &status) != 0 || S_ISLNK(status.st_mode) ||
        !S_ISDIR(status.st_mode) ||
        !bloods_canonical_existing(helpers_path, true, false) ||
        !bloods_join_path(helpers_path, "BloodUpdater", helper_path) ||
        !bloods_verify_helper((const uint8_t *)helper_path,
                           (uint64_t)strlen(helper_path), team_bytes,
                           team_length)) {
        return false;
    }

    NSString *app_requirement_text =
        bloods_requirement_text(bundle, team, true);
    SecRequirementRef app_requirement =
        bloods_create_requirement(app_requirement_text);
    if (!app_requirement) return false;
    SecRequirementRef nested_requirement = NULL;
    bool valid = false;
    do {
        if (!bloods_check_code(app_path, true, app_requirement, bundle, team)) {
            break;
        }

        uint8_t *plist_bytes = NULL;
        size_t plist_length = 0;
        if (!bloods_read_file(info_path, (size_t)8 * 1024 * 1024, &plist_bytes,
                           &plist_length)) {
            break;
        }
        NSData *plist_data = [[NSData alloc]
            initWithBytesNoCopy:plist_bytes
                         length:plist_length
                   freeWhenDone:YES];
        if (!plist_data) {
            free(plist_bytes);
            break;
        }
        NSError *error = nil;
        id plist = [NSPropertyListSerialization
            propertyListWithData:plist_data
                         options:NSPropertyListImmutable
                          format:NULL
                           error:&error];
        if (![plist isKindOfClass:[NSDictionary class]]) break;
        NSDictionary *information = (NSDictionary *)plist;
        id package_type = information[@"CFBundlePackageType"];
        id identifier = information[@"CFBundleIdentifier"];
        id version = information[@"CFBundleVersion"];
        id executable = information[@"CFBundleExecutable"];
        id minimum_os = information[@"LSMinimumSystemVersion"];
        id platforms = information[@"CFBundleSupportedPlatforms"];
        NSString *expected_version = [NSString
            stringWithFormat:@"%llu", (unsigned long long)build];
        if (![package_type isKindOfClass:[NSString class]] ||
            ![package_type isEqualToString:@"APPL"]) {
            break;
        }
        if (![identifier isKindOfClass:[NSString class]] ||
            ![identifier isEqualToString:bundle]) {
            break;
        }
        if (![version isKindOfClass:[NSString class]] ||
            ![version isEqualToString:expected_version]) {
            break;
        }
        if (![minimum_os isKindOfClass:[NSString class]] ||
            ![minimum_os
                isEqualToString:[NSString stringWithUTF8String:
                                    bloods_minimum_os_version]]) {
            break;
        }
        if (![platforms isKindOfClass:[NSArray class]] ||
            [(NSArray *)platforms count] != 1 ||
            ![[(NSArray *)platforms objectAtIndex:0]
                isKindOfClass:[NSString class]] ||
            ![[(NSArray *)platforms objectAtIndex:0]
                isEqualToString:@"MacOSX"]) {
            break;
        }
        char executable_component[PATH_MAX];
        if (!bloods_executable_component(executable, executable_component)) break;
        if (!bloods_join_path(macos_path, executable_component,
                           executable_path)) {
            break;
        }
        if (lstat(executable_path, &status) != 0 ||
            S_ISLNK(status.st_mode) || !S_ISREG(status.st_mode) ||
            (status.st_mode & (S_IXUSR | S_IXGRP | S_IXOTH)) == 0 ||
            !bloods_canonical_existing(executable_path, false, true)) {
            break;
        }
        if (!bloods_validate_macho_file(executable_path, true)) break;

        NSString *nested_text = bloods_requirement_text(nil, team, false);
        nested_requirement = bloods_create_requirement(nested_text);
        if (!nested_requirement) break;
        if (!bloods_walk_nested(app_path, nested_requirement, team,
                             executable_path, 0)) {
            break;
        }
        valid = true;
    } while (0);
    if (nested_requirement) CFRelease(nested_requirement);
    CFRelease(app_requirement);
    return valid;
}

static bool bloods_verify_helper(const uint8_t *path_bytes, uint64_t path_length,
                              const uint8_t *team_bytes,
                              uint64_t team_length) {
    if (!path_bytes || !team_bytes) return false;
    if (!bloods_valid_team_id(team_bytes, team_length)) return false;
    NSString *team = nil;
    NSString *path = nil;
    char helper_path[PATH_MAX];
    if (!bloods_utf8_string(team_bytes, team_length, &team) ||
        !bloods_path_input(path_bytes, path_length, false, helper_path, &path)) {
        return false;
    }
    if (!bloods_host_os_supported()) return false;
    if (!bloods_canonical_existing(helper_path, false, true)) return false;
    struct stat status;
    if (lstat(helper_path, &status) != 0 || S_ISLNK(status.st_mode) ||
        !S_ISREG(status.st_mode) ||
        (status.st_mode & (S_IXUSR | S_IXGRP | S_IXOTH)) == 0) {
        return false;
    }
    if (!bloods_validate_macho_file(helper_path, true)) return false;

    NSString *identifier = @"dev.bloods.updater";
    NSString *text = bloods_requirement_text(identifier, team, false);
    SecRequirementRef requirement = bloods_create_requirement(text);
    if (!requirement) return false;
    bool valid = bloods_check_code(helper_path, false, requirement, identifier,
                                team);
    CFRelease(requirement);
    return valid;
}

int32_t bloods_update_identity(const uint8_t *path, uint64_t path_length,
                            const uint8_t *bundle, uint64_t bundle_length,
                            const uint8_t *team, uint64_t team_length,
                            uint64_t build) {
    @autoreleasepool {
        @try {
            return bloods_verify_app(path, path_length, bundle, bundle_length,
                                  team, team_length, build) ? 1 : 0;
        } @catch (NSException *exception) {
            (void)exception;
            return 0;
        }
    }
}

int32_t bloods_update_helper_identity(const uint8_t *path, uint64_t path_length,
                                   const uint8_t *team, uint64_t team_length) {
    @autoreleasepool {
        @try {
            return bloods_verify_helper(path, path_length, team, team_length)
                       ? 1
                       : 0;
        } @catch (NSException *exception) {
            (void)exception;
            return 0;
        }
    }
}
