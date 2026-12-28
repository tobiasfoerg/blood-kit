// Safe bounded extraction of a signed code-only macOS update ZIP.
//
// The archive must contain one top-level <name>.app directory and may contain
// ditto's top-level __MACOSX AppleDouble metadata directory (ignored). The app
// is extracted privately and exposed as <dest>/Candidate.app. Paths, links,
// special files, duplicates, encryption, permission bits and size/count bounds
// are checked before and during extraction. No shell or system extraction
// helper is used.

#import <Foundation/Foundation.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

// The SDK currently exposes the system library and .tbd but no archive.h.
// These are the stable public libarchive C declarations used by this file.
typedef struct archive bloods_archive;
typedef struct archive_entry bloods_archive_entry;
extern bloods_archive *archive_read_new(void);
extern int archive_read_support_format_zip(bloods_archive *);
extern int archive_read_set_options(bloods_archive *, const char *);
extern int archive_read_open_fd(bloods_archive *, int, size_t);
extern int archive_read_next_header(bloods_archive *, bloods_archive_entry **);
extern ssize_t archive_read_data(bloods_archive *, void *, size_t);
extern int archive_read_data_skip(bloods_archive *);
extern int archive_read_close(bloods_archive *);
extern int archive_read_free(bloods_archive *);
extern const char *archive_entry_pathname(bloods_archive_entry *);
extern const char *archive_entry_symlink(bloods_archive_entry *);
extern const char *archive_entry_hardlink(bloods_archive_entry *);
extern mode_t archive_entry_filetype(bloods_archive_entry *);
extern mode_t archive_entry_perm(bloods_archive_entry *);
extern int64_t archive_entry_size(bloods_archive_entry *);
extern int archive_entry_is_encrypted(bloods_archive_entry *);

enum {
    BLOODS_ARCHIVE_OK = 0,
    BLOODS_ARCHIVE_EOF = 1,
};

enum {
    BLOODS_MAX_ENTRIES = 16384u,
    BLOODS_MAX_PATH_BYTES = 4096u,
    BLOODS_MAX_NAME_BYTES = 255u,
    BLOODS_MAX_COMPONENTS = 128u,
    BLOODS_MAX_TRIE_NODES = 65536u,
    BLOODS_IO_CHUNK = 65536u,
};

typedef enum {
    BLOODS_NODE_IMPLICIT = 0,
    BLOODS_NODE_DIR = 1,
    BLOODS_NODE_FILE = 2,
    BLOODS_NODE_SYMLINK = 3,
} bloods_node_kind;

typedef enum {
    BLOODS_TYPE_FILE = BLOODS_NODE_FILE,
    BLOODS_TYPE_DIR = BLOODS_NODE_DIR,
    BLOODS_TYPE_SYMLINK = BLOODS_NODE_SYMLINK,
} bloods_entry_type;

typedef struct {
    char *key;
    size_t key_len;
    char *raw;
    size_t raw_len;
    mode_t perm;
    uint8_t kind;
    uint8_t explicit_entry;
    uint32_t parent;
    uint32_t *children;
    uint32_t child_count;
    uint32_t child_cap;
} bloods_node;

typedef struct {
    bloods_node *nodes;
    uint32_t node_count;
    uint32_t node_cap;
    uint32_t *slots;
    uint32_t slot_cap;
} bloods_trie;

typedef struct {
    char *buf;
    char *comp[BLOODS_MAX_COMPONENTS + 1];
    size_t count;
} bloods_split;

typedef struct {
    bloods_trie app_tree;
    bloods_trie meta_tree;
    uint64_t expansion_limit;
    uint64_t entries;
    uint64_t declared_total;
    uint64_t actual_total;
    bool have_root;
    char root_name[BLOODS_MAX_NAME_BYTES + 1];
    bool have_app_entry;
    bool app_root_explicit;
    bool meta_root_explicit;
} bloods_scan;

static char *bloods_dup_n(const char *src, size_t len) {
    if (len == SIZE_MAX) return NULL;
    char *out = malloc(len + 1);
    if (out == NULL) return NULL;
    if (len > 0) memcpy(out, src, len);
    out[len] = '\0';
    return out;
}

static bool bloods_valid_utf8(const uint8_t *bytes, size_t len) {
    size_t i = 0;
    while (i < len) {
        uint8_t c = bytes[i++];
        if (c < 0x80) {
            if (c == 0) return false;
            continue;
        }
        if (c >= 0xC2 && c <= 0xDF) {
            if (i >= len || (bytes[i] & 0xC0) != 0x80) return false;
            i++;
        } else if (c >= 0xE0 && c <= 0xEF) {
            if (i + 1 >= len) return false;
            uint8_t b1 = bytes[i];
            uint8_t b2 = bytes[i + 1];
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80) return false;
            if (c == 0xE0 && b1 < 0xA0) return false;
            if (c == 0xED && b1 >= 0xA0) return false;
            i += 2;
        } else if (c >= 0xF0 && c <= 0xF4) {
            if (i + 2 >= len) return false;
            uint8_t b1 = bytes[i];
            uint8_t b2 = bytes[i + 1];
            uint8_t b3 = bytes[i + 2];
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80) return false;
            if (c == 0xF0 && b1 < 0x90) return false;
            if (c == 0xF4 && b1 >= 0x90) return false;
            i += 3;
        } else {
            return false;
        }
    }
    return true;
}

static bool bloods_has_control(const uint8_t *bytes, size_t len) {
    for (size_t i = 0; i < len; i++) {
        if (bytes[i] < 0x20 || bytes[i] == 0x7F) return true;
    }
    return false;
}

static bool bloods_prepare_host_path(const uint8_t *path, uint64_t len, char **out) {
    if (path == NULL || out == NULL || len == 0 || len > BLOODS_MAX_PATH_BYTES) return false;
    size_t n = (size_t)len;
    if (path[0] != '/' || n == 1 || path[n - 1] == '/') return false;
    if (memchr(path, 0, n) != NULL) return false;
    if (bloods_has_control(path, n)) return false;
    if (!bloods_valid_utf8(path, n)) return false;
    size_t slash = 0;
    for (size_t i = 0; i < n; i++) {
        if (path[i] == '/') slash = i;
    }
    size_t base_len = n - slash - 1;
    if (base_len == 0) return false;
    if ((base_len == 1 && path[slash + 1] == '.') ||
        (base_len == 2 && path[slash + 1] == '.' && path[slash + 2] == '.')) {
        return false;
    }
    char *copy = bloods_dup_n((const char *)path, n);
    if (copy == NULL) return false;
    *out = copy;
    return true;
}

static bool bloods_split_parent(const char *dest, char **parent_out, char **base_out) {
    size_t len = strlen(dest);
    size_t slash = 0;
    for (size_t i = 0; i < len; i++) {
        if (dest[i] == '/') slash = i;
    }
    size_t parent_len = (slash == 0) ? 1 : slash;
    char *parent = bloods_dup_n(dest, parent_len);
    char *base = bloods_dup_n(dest + slash + 1, len - slash - 1);
    if (parent == NULL || base == NULL) {
        free(parent);
        free(base);
        return false;
    }
    *parent_out = parent;
    *base_out = base;
    return true;
}

static bool bloods_split_archive(const char *path, bool is_dir, bloods_split *out) {
    memset(out, 0, sizeof(*out));
    if (path == NULL) return false;
    size_t len = strlen(path);
    if (len == 0 || len > BLOODS_MAX_PATH_BYTES) return false;
    if (path[0] == '/') return false;
    if (bloods_has_control((const uint8_t *)path, len)) return false;
    if (!bloods_valid_utf8((const uint8_t *)path, len)) return false;
    for (size_t i = 0; i < len; i++) {
        if (path[i] == '\\') return false;
    }
    if (path[len - 1] == '/') {
        if (!is_dir) return false;
        len--;
        if (len == 0 || path[len - 1] == '/') return false;
    }
    if (len == 0) return false;

    char *buf = malloc(len + 1);
    if (buf == NULL) return false;
    memcpy(buf, path, len);
    buf[len] = '\0';

    size_t count = 0;
    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || buf[i] == '/') {
            if (i == start) {
                free(buf);
                return false;
            }
            size_t clen = i - start;
            if (clen > BLOODS_MAX_NAME_BYTES || count >= BLOODS_MAX_COMPONENTS) {
                free(buf);
                return false;
            }
            buf[i] = '\0';
            char *comp = buf + start;
            if ((clen == 1 && comp[0] == '.') ||
                (clen == 2 && comp[0] == '.' && comp[1] == '.')) {
                free(buf);
                return false;
            }
            out->comp[count++] = comp;
            start = i + 1;
        }
    }
    if (count == 0) {
        free(buf);
        return false;
    }
    out->buf = buf;
    out->count = count;
    return true;
}

static void bloods_split_free(bloods_split *split) {
    free(split->buf);
    split->buf = NULL;
    split->count = 0;
}

static bool bloods_validate_symlink_target(const char *target, size_t parent_depth) {
    if (target == NULL) return false;
    size_t len = strlen(target);
    if (len == 0 || len > BLOODS_MAX_PATH_BYTES) return false;
    if (target[0] == '/' || target[len - 1] == '/') return false;
    if (bloods_has_control((const uint8_t *)target, len)) return false;
    if (!bloods_valid_utf8((const uint8_t *)target, len)) return false;
    for (size_t i = 0; i < len; i++) {
        if (target[i] == '\\') return false;
    }
    size_t depth = parent_depth;
    size_t comps = 0;
    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || target[i] == '/') {
            size_t clen = i - start;
            if (clen == 0 || clen > BLOODS_MAX_NAME_BYTES) return false;
            if (++comps > BLOODS_MAX_COMPONENTS) return false;
            if (clen == 2 && target[start] == '.' && target[start + 1] == '.') {
                if (depth == 0) return false;
                depth--;
            } else if (!(clen == 1 && target[start] == '.')) {
                if (depth >= BLOODS_MAX_PATH_BYTES) return false;
                depth++;
            }
            start = i + 1;
        }
    }
    return true;
}

static bool bloods_normalize_key(const char *raw, size_t len, char **key_out, size_t *key_len_out) {
    bool ok = false;
    char *result = NULL;
    size_t result_len = 0;
    @autoreleasepool {
        NSString *str = [[NSString alloc] initWithBytes:raw length:len encoding:NSUTF8StringEncoding];
        if (str != nil) {
            NSString *nfd = [str decomposedStringWithCanonicalMapping];
            NSLocale *posix = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
            NSString *folded = [nfd lowercaseStringWithLocale:posix];
            NSData *data = [folded dataUsingEncoding:NSUTF8StringEncoding allowLossyConversion:NO];
            if (data != nil && data.length > 0 && data.length <= SIZE_MAX - 1) {
                result_len = (size_t)data.length;
                result = malloc(result_len + 1);
                if (result != NULL) {
                    memcpy(result, data.bytes, result_len);
                    result[result_len] = '\0';
                    ok = true;
                }
            }
        }
    }
    if (!ok) {
        free(result);
        return false;
    }
    *key_out = result;
    *key_len_out = result_len;
    return true;
}

static uint64_t bloods_trie_hash(uint32_t parent, const char *key, size_t len) {
    uint64_t h = 1469598103934665603ULL;
    uint64_t p = parent;
    for (int i = 0; i < 8; i++) {
        h ^= (uint8_t)(p & 0xFFu);
        h *= 1099511628211ULL;
        p >>= 8;
    }
    for (size_t i = 0; i < len; i++) {
        h ^= (uint8_t)key[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static bool bloods_trie_rehash(bloods_trie *trie, uint32_t new_cap) {
    uint32_t *slots = malloc((size_t)new_cap * sizeof(uint32_t));
    if (slots == NULL) return false;
    for (uint32_t i = 0; i < new_cap; i++) slots[i] = UINT32_MAX;
    uint32_t mask = new_cap - 1;
    for (uint32_t i = 1; i < trie->node_count; i++) {
        const bloods_node *node = &trie->nodes[i];
        uint32_t pos = (uint32_t)(bloods_trie_hash(node->parent, node->key, node->key_len) & mask);
        while (slots[pos] != UINT32_MAX) pos = (pos + 1) & mask;
        slots[pos] = i;
    }
    free(trie->slots);
    trie->slots = slots;
    trie->slot_cap = new_cap;
    return true;
}

static bool bloods_trie_init_node(bloods_trie *trie, uint32_t parent, char **key, size_t key_len,
                               char **raw, size_t raw_len, uint8_t kind, mode_t perm,
                               uint32_t *idx_out) {
    if (trie->node_count >= BLOODS_MAX_TRIE_NODES) return false;
    if (trie->slot_cap == 0) {
        if (!bloods_trie_rehash(trie, 256)) return false;
    } else if ((size_t)(trie->node_count + 1) * 10 >= (size_t)trie->slot_cap * 7) {
        if (!bloods_trie_rehash(trie, trie->slot_cap * 2)) return false;
    }
    if (trie->node_count == trie->node_cap) {
        uint32_t new_cap = trie->node_cap == 0 ? 64 : trie->node_cap * 2;
        bloods_node *nodes = realloc(trie->nodes, (size_t)new_cap * sizeof(bloods_node));
        if (nodes == NULL) return false;
        trie->nodes = nodes;
        trie->node_cap = new_cap;
    }
    if (parent != UINT32_MAX) {
        bloods_node *pnode = &trie->nodes[parent];
        if (pnode->child_count == pnode->child_cap) {
            uint32_t new_cap = pnode->child_cap == 0 ? 4 : pnode->child_cap * 2;
            uint32_t *children = realloc(pnode->children, (size_t)new_cap * sizeof(uint32_t));
            if (children == NULL) return false;
            pnode->children = children;
            pnode->child_cap = new_cap;
        }
    }
    uint32_t idx = trie->node_count;
    bloods_node *node = &trie->nodes[idx];
    memset(node, 0, sizeof(*node));
    node->key = *key;
    node->key_len = key_len;
    node->raw = *raw;
    node->raw_len = raw_len;
    node->perm = perm;
    node->kind = kind;
    node->explicit_entry = (kind != BLOODS_NODE_IMPLICIT) ? 1 : 0;
    node->parent = parent;
    if (parent != UINT32_MAX) {
        bloods_node *pnode = &trie->nodes[parent];
        pnode->children[pnode->child_count++] = idx;
    }
    trie->node_count++;
    *idx_out = idx;
    if (parent != UINT32_MAX) {
        uint32_t mask = trie->slot_cap - 1;
        uint32_t pos = (uint32_t)(bloods_trie_hash(parent, node->key, node->key_len) & mask);
        while (trie->slots[pos] != UINT32_MAX) pos = (pos + 1) & mask;
        trie->slots[pos] = idx;
    }
    *key = NULL;
    *raw = NULL;
    return true;
}

static bool bloods_trie_init(bloods_trie *trie, const char *root_key, const char *root_raw) {
    memset(trie, 0, sizeof(*trie));
    char *key = bloods_dup_n(root_key, strlen(root_key));
    char *raw = bloods_dup_n(root_raw, strlen(root_raw));
    uint32_t idx = 0;
    if (key == NULL || raw == NULL ||
        !bloods_trie_init_node(trie, UINT32_MAX, &key, strlen(key), &raw, strlen(raw),
                            BLOODS_NODE_DIR, 0755, &idx)) {
        free(key);
        free(raw);
        for (uint32_t i = 0; i < trie->node_count; i++) {
            free(trie->nodes[i].key);
            free(trie->nodes[i].raw);
            free(trie->nodes[i].children);
        }
        free(trie->nodes);
        free(trie->slots);
        memset(trie, 0, sizeof(*trie));
        return false;
    }
    trie->nodes[0].explicit_entry = 0;
    return true;
}

static void bloods_trie_free(bloods_trie *trie) {
    for (uint32_t i = 0; i < trie->node_count; i++) {
        free(trie->nodes[i].key);
        free(trie->nodes[i].raw);
        free(trie->nodes[i].children);
    }
    free(trie->nodes);
    free(trie->slots);
    memset(trie, 0, sizeof(*trie));
}

static bool bloods_trie_lookup(const bloods_trie *trie, uint32_t parent, const char *key,
                            size_t key_len, uint32_t *idx_out) {
    if (trie->slot_cap == 0) return false;
    uint32_t mask = trie->slot_cap - 1;
    uint32_t pos = (uint32_t)(bloods_trie_hash(parent, key, key_len) & mask);
    for (uint32_t probes = 0; probes < trie->slot_cap; probes++) {
        uint32_t idx = trie->slots[pos];
        if (idx == UINT32_MAX) return false;
        const bloods_node *node = &trie->nodes[idx];
        if (node->parent == parent && node->key_len == key_len &&
            memcmp(node->key, key, key_len) == 0) {
            *idx_out = idx;
            return true;
        }
        pos = (pos + 1) & mask;
    }
    return false;
}

static bool bloods_trie_add_node(bloods_trie *trie, uint32_t parent, const char *key, size_t key_len,
                              const char *raw, size_t raw_len, uint8_t kind, mode_t perm,
                              uint32_t *idx_out) {
    char *key_copy = bloods_dup_n(key, key_len);
    char *raw_copy = bloods_dup_n(raw, raw_len);
    if (key_copy == NULL || raw_copy == NULL) {
        free(key_copy);
        free(raw_copy);
        return false;
    }
    if (!bloods_trie_init_node(trie, parent, &key_copy, key_len, &raw_copy, raw_len,
                            kind, perm, idx_out)) {
        free(key_copy);
        free(raw_copy);
        return false;
    }
    return true;
}

static bool bloods_trie_add_path(bloods_trie *trie, char **comps, size_t count,
                              bloods_entry_type type, mode_t perm) {
    uint32_t current = 0;
    for (size_t i = 1; i < count; i++) {
        const char *raw = comps[i];
        size_t raw_len = strlen(raw);
        char *key = NULL;
        size_t key_len = 0;
        if (!bloods_normalize_key(raw, raw_len, &key, &key_len)) return false;
        uint32_t next = UINT32_MAX;
        bool found = bloods_trie_lookup(trie, current, key, key_len, &next);
        bool last = (i + 1 == count);
        if (found) {
            bloods_node *node = &trie->nodes[next];
            if (!last) {
                if (node->kind != BLOODS_NODE_IMPLICIT && node->kind != BLOODS_NODE_DIR) {
                    free(key);
                    return false;
                }
            } else {
                if (node->kind != BLOODS_NODE_IMPLICIT) {
                    free(key);
                    return false;
                }
                if (type == BLOODS_TYPE_DIR) {
                    node->kind = BLOODS_NODE_DIR;
                    node->explicit_entry = 1;
                    node->perm = perm;
                } else {
                    if (node->child_count != 0) {
                        free(key);
                        return false;
                    }
                    node->kind = (type == BLOODS_TYPE_FILE) ? BLOODS_NODE_FILE : BLOODS_NODE_SYMLINK;
                    node->explicit_entry = 1;
                    node->perm = perm;
                }
            }
            current = next;
        } else {
            uint8_t kind = (uint8_t)BLOODS_NODE_IMPLICIT;
            if (last) kind = (uint8_t)type;
            if (!bloods_trie_add_node(trie, current, key, key_len, raw, raw_len,
                                   kind, last ? perm : 0755, &next)) {
                free(key);
                return false;
            }
            current = next;
        }
        free(key);
    }
    return true;
}

static bool bloods_write_all(int fd, const uint8_t *buf, size_t len) {
    size_t done = 0;
    while (done < len) {
        ssize_t n = write(fd, buf + done, len - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        done += (size_t)n;
    }
    return true;
}

static bool bloods_open_or_make_dir(int parent_fd, const char *name, int *out_fd) {
    int fd = openat(parent_fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd >= 0) {
        *out_fd = fd;
        return true;
    }
    if (errno != ENOENT) return false;
    if (mkdirat(parent_fd, name, 0700) != 0 && errno != EEXIST) return false;
    fd = openat(parent_fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return false;
    *out_fd = fd;
    return true;
}

static bool bloods_open_chain(int root_fd, const char *const *names,
                           size_t name_count, int *out_fd) {
    if (name_count == 0) {
        int dup_fd = dup(root_fd);
        if (dup_fd < 0) return false;
        *out_fd = dup_fd;
        return true;
    }
    int current = -1;
    for (size_t i = 0; i < name_count; i++) {
        int parent = (i == 0) ? root_fd : current;
        int next = -1;
        if (!bloods_open_or_make_dir(parent, names[i], &next)) {
            if (current >= 0) close(current);
            return false;
        }
        if (current >= 0) close(current);
        current = next;
    }
    *out_fd = current;
    return true;
}

static void bloods_build_output_names(const bloods_split *split, const char **names) {
    names[0] = "Candidate.app";
    for (size_t i = 1; i < split->count; i++) names[i] = split->comp[i];
}

static bool bloods_make_dirs(int dest_fd, const bloods_split *split) {
    const char *names[BLOODS_MAX_COMPONENTS + 1];
    bloods_build_output_names(split, names);
    int fd = -1;
    if (!bloods_open_chain(dest_fd, names, split->count, &fd)) return false;
    return close(fd) == 0;
}

static bool bloods_write_symlink(int dest_fd, const bloods_split *split, const char *target) {
    const char *names[BLOODS_MAX_COMPONENTS + 1];
    bloods_build_output_names(split, names);
    int parent_fd = -1;
    if (split->count < 2) return false;
    if (!bloods_open_chain(dest_fd, names, split->count - 1, &parent_fd)) return false;
    int rc = symlinkat(target, parent_fd, names[split->count - 1]);
    int saved_errno = errno;
    if (close(parent_fd) != 0) rc = -1;
    errno = saved_errno;
    return rc == 0;
}

static bool bloods_write_file(bloods_scan *scan, int dest_fd, bloods_archive *archive,
                           const bloods_split *split, uint64_t declared, mode_t perm) {
    const char *names[BLOODS_MAX_COMPONENTS + 1];
    bloods_build_output_names(split, names);
    if (split->count < 2) return false;
    int parent_fd = -1;
    if (!bloods_open_chain(dest_fd, names, split->count - 1, &parent_fd)) return false;
    const char *final_name = names[split->count - 1];
    int fd = openat(parent_fd, final_name,
                    O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    int saved_errno = errno;
    if (close(parent_fd) != 0 || fd < 0) {
        if (fd >= 0) close(fd);
        errno = saved_errno;
        return false;
    }

    bool ok = true;
    uint64_t written = 0;
    uint8_t buf[BLOODS_IO_CHUNK];
    while (ok) {
        uint64_t remaining = scan->expansion_limit - scan->actual_total;
        size_t want = sizeof(buf);
        if (remaining < (uint64_t)want) want = (size_t)remaining + 1;
        ssize_t n = archive_read_data(archive, buf, want);
        if (n < 0) {
            ok = false;
            break;
        }
        if (n == 0) break;
        uint64_t amount = (uint64_t)n;
        if (amount > remaining || written > declared || amount > declared - written) {
            ok = false;
            break;
        }
        if (!bloods_write_all(fd, buf, (size_t)n)) {
            ok = false;
            break;
        }
        written += amount;
        scan->actual_total += amount;
    }
    if (ok && written != declared) ok = false;
    if (ok && fchmod(fd, perm) != 0) ok = false;
    if (ok && fsync(fd) != 0) ok = false;
    if (close(fd) != 0) ok = false;
    return ok;
}

static bool bloods_apply_dir_perms(int parent_fd, const bloods_trie *trie, uint32_t idx) {
    const bloods_node *node = &trie->nodes[idx];
    int dir_fd = openat(parent_fd, node->raw, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir_fd < 0) return false;
    bool ok = true;
    for (uint32_t i = 0; i < node->child_count && ok; i++) {
        uint32_t child_idx = node->children[i];
        const bloods_node *child = &trie->nodes[child_idx];
        if (child->kind == BLOODS_NODE_IMPLICIT || child->kind == BLOODS_NODE_DIR) {
            ok = bloods_apply_dir_perms(dir_fd, trie, child_idx);
        }
    }
    if (ok && fchmod(dir_fd, node->perm) != 0) ok = false;
    if (ok && fsync(dir_fd) != 0) ok = false;
    if (close(dir_fd) != 0) ok = false;
    return ok;
}

static void bloods_remove_tree(int parent_fd, const char *name) {
    struct stat st;
    if (fstatat(parent_fd, name, &st, AT_SYMLINK_NOFOLLOW) != 0) return;
    if (S_ISDIR(st.st_mode)) {
        int dir_fd = openat(parent_fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (dir_fd < 0) {
            (void)fchmodat(parent_fd, name, 0700, AT_SYMLINK_NOFOLLOW);
            dir_fd = openat(parent_fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        }
        if (dir_fd >= 0) {
            DIR *dir = fdopendir(dir_fd);
            if (dir != NULL) {
                struct dirent *entry;
                while ((entry = readdir(dir)) != NULL) {
                    if (strcmp(entry->d_name, ".") == 0 ||
                        strcmp(entry->d_name, "..") == 0) {
                        continue;
                    }
                    bloods_remove_tree(dirfd(dir), entry->d_name);
                }
                closedir(dir);
            } else {
                close(dir_fd);
            }
        }
        (void)unlinkat(parent_fd, name, AT_REMOVEDIR);
    } else {
        (void)unlinkat(parent_fd, name, 0);
    }
}

static bool bloods_scan_init(bloods_scan *scan, uint64_t expansion_limit) {
    memset(scan, 0, sizeof(*scan));
    scan->expansion_limit = expansion_limit;
    if (!bloods_trie_init(&scan->app_tree, "candidate.app", "Candidate.app")) return false;
    if (!bloods_trie_init(&scan->meta_tree, "__macosx", "__MACOSX")) {
        bloods_trie_free(&scan->app_tree);
        return false;
    }
    return true;
}

static void bloods_scan_free(bloods_scan *scan) {
    bloods_trie_free(&scan->app_tree);
    bloods_trie_free(&scan->meta_tree);
    memset(scan, 0, sizeof(*scan));
}

static bool bloods_process_entry(bloods_scan *scan, bloods_archive *archive, bloods_archive_entry *entry,
                              bool extract, int dest_fd) {
    const char *path = archive_entry_pathname(entry);
    if (path == NULL) return false;

    if (archive_entry_hardlink(entry) != NULL) return false;
    if (archive_entry_is_encrypted(entry) != 0) return false;

    mode_t raw_perm = archive_entry_perm(entry);
    if ((raw_perm & (S_ISUID | S_ISGID | S_ISVTX)) != 0) return false;

    size_t path_len = strlen(path);
    mode_t ft = archive_entry_filetype(entry);
    bool is_dir = false;
    bool is_reg = false;
    bool is_lnk = false;
    if (ft == S_IFDIR) {
        is_dir = true;
    } else if (ft == S_IFREG) {
        is_reg = true;
    } else if (ft == S_IFLNK) {
        is_lnk = true;
    } else if (ft == 0) {
        if (path_len > 0 && path[path_len - 1] == '/') is_dir = true;
        else is_reg = true;
    } else {
        return false;
    }

    const char *target = archive_entry_symlink(entry);
    if (is_lnk) {
        if (target == NULL) return false;
    } else if (target != NULL) {
        return false;
    }

    bloods_entry_type type = is_dir ? BLOODS_TYPE_DIR : (is_reg ? BLOODS_TYPE_FILE : BLOODS_TYPE_SYMLINK);
    mode_t perm = raw_perm & 0777;
    if (perm == 0) perm = is_dir ? 0755 : (is_lnk ? 0777 : 0644);

    bloods_split split;
    if (!bloods_split_archive(path, is_dir, &split)) return false;

    int64_t size = archive_entry_size(entry);
    if (size < 0) {
        bloods_split_free(&split);
        return false;
    }

    bool meta = (strcmp(split.comp[0], "__MACOSX") == 0);
    if (meta) {
        if (is_lnk) {
            bloods_split_free(&split);
            return false;
        }
    } else {
        if (!scan->have_root) {
            size_t root_len = strlen(split.comp[0]);
            if (root_len <= 4 || root_len > BLOODS_MAX_NAME_BYTES ||
                strcmp(split.comp[0] + root_len - 4, ".app") != 0) {
                bloods_split_free(&split);
                return false;
            }
            memcpy(scan->root_name, split.comp[0], root_len);
            scan->root_name[root_len] = '\0';
            scan->have_root = true;
        } else if (strcmp(split.comp[0], scan->root_name) != 0) {
            bloods_split_free(&split);
            return false;
        }
    }

    if (is_lnk) {
        if (split.count < 2) {
            bloods_split_free(&split);
            return false;
        }
        size_t parent_depth = split.count - 2;
        if (!bloods_validate_symlink_target(target, parent_depth)) {
            bloods_split_free(&split);
            return false;
        }
    }

    uint64_t declared = 0;
    if (is_dir) {
        if (size != 0) {
            bloods_split_free(&split);
            return false;
        }
    } else if (is_reg) {
        declared = (uint64_t)size;
    } else {
        size_t target_len = strlen(target);
        if (target_len == 0 || target_len > BLOODS_MAX_PATH_BYTES) {
            bloods_split_free(&split);
            return false;
        }
        declared = (uint64_t)target_len;
    }
    if (declared > scan->expansion_limit - scan->declared_total) {
        bloods_split_free(&split);
        return false;
    }
    scan->declared_total += declared;

    if (meta) {
        if (split.count == 1) {
            if (!is_dir || scan->meta_root_explicit) {
                bloods_split_free(&split);
                return false;
            }
            scan->meta_root_explicit = true;
        } else if (!bloods_trie_add_path(&scan->meta_tree, split.comp, split.count, type, perm)) {
            bloods_split_free(&split);
            return false;
        }
    } else {
        scan->have_app_entry = true;
        if (split.count == 1) {
            if (!is_dir || scan->app_root_explicit) {
                bloods_split_free(&split);
                return false;
            }
            scan->app_root_explicit = true;
            bloods_node *root = &scan->app_tree.nodes[0];
            root->kind = BLOODS_NODE_DIR;
            root->explicit_entry = 1;
            root->perm = perm;
        } else if (!bloods_trie_add_path(&scan->app_tree, split.comp, split.count, type, perm)) {
            bloods_split_free(&split);
            return false;
        }
    }

    bool ok = true;
    if (extract) {
        if (meta) {
            ok = (archive_read_data_skip(archive) == BLOODS_ARCHIVE_OK);
        } else if (is_dir) {
            ok = bloods_make_dirs(dest_fd, &split);
            if (ok) ok = (archive_read_data_skip(archive) == BLOODS_ARCHIVE_OK);
        } else if (is_lnk) {
            ok = bloods_write_symlink(dest_fd, &split, target);
            if (ok) ok = (archive_read_data_skip(archive) == BLOODS_ARCHIVE_OK);
        } else {
            ok = bloods_write_file(scan, dest_fd, archive, &split, declared, perm);
        }
    }
    bloods_split_free(&split);
    return ok;
}

static bool bloods_scan_archive(bloods_scan *scan, bloods_archive *archive, bool extract, int dest_fd) {
    bloods_archive_entry *entry = NULL;
    for (;;) {
        int rc = archive_read_next_header(archive, &entry);
        if (rc == BLOODS_ARCHIVE_EOF) break;
        if (rc != BLOODS_ARCHIVE_OK) return false;
        if (++scan->entries > BLOODS_MAX_ENTRIES) return false;
        if (!bloods_process_entry(scan, archive, entry, extract, dest_fd)) return false;
    }
    return scan->have_root && scan->have_app_entry;
}

static bloods_archive *bloods_open_zip(int zip_fd) {
    if (lseek(zip_fd, 0, SEEK_SET) < 0) return NULL;
    bloods_archive *archive = archive_read_new();
    if (archive == NULL) return NULL;
    if (archive_read_support_format_zip(archive) != BLOODS_ARCHIVE_OK ||
        archive_read_set_options(archive, "zip:!mac-ext") != BLOODS_ARCHIVE_OK ||
        archive_read_open_fd(archive, zip_fd, BLOODS_IO_CHUNK) != BLOODS_ARCHIVE_OK) {
        (void)archive_read_free(archive);
        return NULL;
    }
    return archive;
}

static bool bloods_close_zip(bloods_archive *archive, bool require_ok) {
    int close_rc = archive_read_close(archive);
    int free_rc = archive_read_free(archive);
    return !require_ok || (close_rc == BLOODS_ARCHIVE_OK && free_rc == BLOODS_ARCHIVE_OK);
}

static bool bloods_validate_zip(int zip_fd, uint64_t expansion_limit) {
    bloods_scan scan;
    if (!bloods_scan_init(&scan, expansion_limit)) return false;
    bloods_archive *archive = bloods_open_zip(zip_fd);
    if (archive == NULL) {
        bloods_scan_free(&scan);
        return false;
    }
    bool ok = bloods_scan_archive(&scan, archive, false, -1);
    if (!bloods_close_zip(archive, ok)) ok = false;
    bloods_scan_free(&scan);
    return ok;
}

static bool bloods_extract_zip(int zip_fd, int dest_fd, uint64_t expansion_limit) {
    bloods_scan scan;
    if (!bloods_scan_init(&scan, expansion_limit)) return false;
    bloods_archive *archive = bloods_open_zip(zip_fd);
    if (archive == NULL) {
        bloods_scan_free(&scan);
        return false;
    }
    bool ok = bloods_scan_archive(&scan, archive, true, dest_fd);
    if (!bloods_close_zip(archive, ok)) ok = false;
    if (ok && !bloods_apply_dir_perms(dest_fd, &scan.app_tree, 0)) ok = false;
    bloods_scan_free(&scan);
    return ok;
}

static bool bloods_stat_same(const struct stat *left, const struct stat *right) {
    return left->st_dev == right->st_dev &&
           left->st_ino == right->st_ino &&
           left->st_size == right->st_size &&
           left->st_mtimespec.tv_sec == right->st_mtimespec.tv_sec &&
           left->st_mtimespec.tv_nsec == right->st_mtimespec.tv_nsec &&
           left->st_ctimespec.tv_sec == right->st_ctimespec.tv_sec &&
           left->st_ctimespec.tv_nsec == right->st_ctimespec.tv_nsec;
}

static bool bloods_extract_impl(int input_fd,
                             const uint8_t *dest_path, uint64_t dest_len,
                             uint64_t expansion_limit) {
    bool ok = false;
    char *dest = NULL;
    char *parent_path = NULL;
    char *dest_name = NULL;
    int parent_fd = -1;
    int zip_fd = -1;
    int dest_fd = -1;
    bool dest_created = false;

    if (expansion_limit == 0) return false;
    if (!bloods_prepare_host_path(dest_path, dest_len, &dest)) goto done;
    if (!bloods_split_parent(dest, &parent_path, &dest_name)) goto done;

    parent_fd = open(parent_path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY);
    if (parent_fd < 0) goto done;

    struct stat existing;
    if (fstatat(parent_fd, dest_name, &existing, AT_SYMLINK_NOFOLLOW) == 0) goto done;
    if (errno != ENOENT) goto done;

    zip_fd = fcntl(input_fd, F_DUPFD_CLOEXEC, 0);
    if (zip_fd < 0) goto done;
    struct stat zip_stat;
    if (fstat(zip_fd, &zip_stat) != 0 || !S_ISREG(zip_stat.st_mode) ||
        zip_stat.st_size <= 0) {
        goto done;
    }

    if (!bloods_validate_zip(zip_fd, expansion_limit)) goto done;
    struct stat after_validate;
    if (fstat(zip_fd, &after_validate) != 0 ||
        !bloods_stat_same(&zip_stat, &after_validate)) {
        goto done;
    }

    if (mkdirat(parent_fd, dest_name, 0700) != 0) goto done;
    dest_created = true;
    dest_fd = openat(parent_fd, dest_name,
                     O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dest_fd < 0) goto done;
    if (fchmod(dest_fd, 0700) != 0) goto done;

    if (!bloods_extract_zip(zip_fd, dest_fd, expansion_limit)) goto done;
    if (fsync(dest_fd) != 0) goto done;
    if (fsync(parent_fd) != 0) goto done;
    struct stat after_extract;
    if (fstat(zip_fd, &after_extract) != 0 ||
        !bloods_stat_same(&zip_stat, &after_extract)) {
        goto done;
    }
    ok = true;

done:
    if (!ok && dest_created) {
        if (dest_fd >= 0) {
            close(dest_fd);
            dest_fd = -1;
        }
        if (parent_fd >= 0 && dest_name != NULL) bloods_remove_tree(parent_fd, dest_name);
    }
    if (dest_fd >= 0) close(dest_fd);
    if (zip_fd >= 0) close(zip_fd);
    if (parent_fd >= 0) close(parent_fd);
    free(dest);
    free(parent_path);
    free(dest_name);
    return ok;
}

int32_t bloods_update_extract_fd(int32_t input_fd, const uint8_t *dest, uint64_t dest_len,
                              uint64_t expansion_limit) {
    @autoreleasepool {
        return bloods_extract_impl(input_fd, dest, dest_len, expansion_limit) ? 1 : 0;
    }
}

int32_t bloods_update_extract(const uint8_t *zip, uint64_t zip_len,
                           const uint8_t *dest, uint64_t dest_len,
                           uint64_t expansion_limit) {
    int32_t result = 0;
    @autoreleasepool {
        char *path = NULL;
        if (!bloods_prepare_host_path(zip, zip_len, &path)) return 0;
        int fd = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
        free(path);
        if (fd < 0) return 0;
        result = bloods_update_extract_fd(fd, dest, dest_len, expansion_limit);
        close(fd);
    }
    return result;
}
