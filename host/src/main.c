#include "yag.h"
#include <curl/curl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "--init-dedicated-quota")) {
        if (argc == 3 && dedicated_quota_init(argv[2]) == 0) return 0;
        fputs("Cannot initialize quota: specify a new absolute path in a private directory\n", stderr);
        return 1;
    }
    yag_config config;
    signal(SIGPIPE, SIG_IGN);
    if (config_load(&config)) return 1;
    if (curl_global_init(CURL_GLOBAL_DEFAULT)) return 1;
    int rc=server_run(&config);
    curl_global_cleanup();
    config_free(&config);
    return rc ? 1 : 0;
}
