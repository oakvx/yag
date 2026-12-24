#include "yag.h"
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

/* The ledger has a version header and one byte per reserved attempt.
 * The size is the count, so a charge never overwrites an earlier charge. */
static const char header[] = "YAG-DEDICATED-REQUESTS-v1\n";
static pthread_mutex_t writer = PTHREAD_MUTEX_INITIALIZER;

int dedicated_quota_init(const char *path) {
    if (*path != '/') return -1;
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    int ok = write(fd, header, sizeof(header) - 1) == (ssize_t)(sizeof(header) - 1)
        && fsync(fd) == 0;
    if (close(fd) < 0) ok = 0;
    return ok ? 0 : -1;
}

long long dedicated_quota_used(const yag_config *cfg) {
    struct stat st;
    off_t start = (off_t)(sizeof(header) - 1);
    if (cfg->dedicated_quota_fd < 0 || fstat(cfg->dedicated_quota_fd, &st) ||
        st.st_nlink != 1 || st.st_size < start) return -1;
    return (long long)(st.st_size - start);
}

int dedicated_quota_open(yag_config *cfg) {
    const char *path = getenv("YAG_DEDICATED_QUOTA_FILE");
    cfg->dedicated_quota_fd = -1;
    if (!path || !*path) return cfg->dedicated_request_limit ? -1 : 0;
    if (*path != '/' || !cfg->dedicated_request_limit) return -1;
    int fd = open(path, O_RDWR | O_APPEND | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) return -1;
    struct stat st;
    char prefix[sizeof(header) - 1];
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != geteuid() ||
        st.st_nlink != 1 || (st.st_mode & 0077) ||
        pread(fd, prefix, sizeof(prefix), 0) != (ssize_t)sizeof(prefix) ||
        memcmp(prefix, header, sizeof(prefix))) {
        close(fd);
        return -1;
    }
    cfg->dedicated_quota_fd = fd;
    return 0;
}

static int file_lock(int fd, int operation) {
    int result;
    do { result = flock(fd, operation); } while (result < 0 && errno == EINTR);
    return result;
}

int dedicated_quota_reserve(const yag_config *cfg) {
    int fd = cfg->dedicated_quota_fd;
    if (fd < 0) return 1;
    /* The mutex covers threads sharing an open file description, flock covers
     * independent Hosts on the same local filesystem. No gateway lock is held. */
    pthread_mutex_lock(&writer);
    int admitted = 0;
    if (file_lock(fd, LOCK_EX) == 0) {
        long long used = dedicated_quota_used(cfg);
        if (used >= 0 && used < cfg->dedicated_request_limit) {
            ssize_t n;
            do { n = write(fd, "+", 1); } while (n < 0 && errno == EINTR);
            if (n == 1 && fsync(fd) == 0) admitted = 1;
        }
        if (file_lock(fd, LOCK_UN) < 0) admitted = 0;
    }
    pthread_mutex_unlock(&writer);
    return admitted;
}
