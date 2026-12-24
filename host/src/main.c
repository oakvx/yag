#include "yag.h"
#include "startup.h"
#include <curl/curl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void usage(FILE *out) {
    fputs("YAG " YAG_VERSION " - local gateway for OpenAI-compatible inference servers\n\n"
        "Usage:\n"
        "  yag init [--upstream URL] [--config FILE]   create a private configuration\n"
        "  yag [--config FILE]                         start the gateway\n"
        "  yag --check [--config FILE]                 test the configuration and backend\n"
        "  yag --version | --help\n"
        "  yag --init-dedicated-quota FILE             create a durable request counter\n\n"
        "Without --config, settings come from YAG_* environment variables. If YAG_API_KEY\n"
        "is not set, YAG reads the file created by 'yag init' ($YAG_CONFIG, or\n"
        "~/.config/yag/yag.env).\n",out);
}
int main(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "--init-dedicated-quota")) {
        if (argc == 3 && dedicated_quota_init(argv[2]) == 0) return 0;
        fputs("Cannot initialize quota: specify a new absolute path in a private directory\n", stderr);
        return 1;
    }
    const char *file=NULL,*upstream=NULL;
    int init=0,check=0;
    for (int i=1;i<argc;i++) {
        const char *value=i+1<argc?argv[i+1]:NULL;
        if (!strcmp(argv[i],"--version")) {puts("yag " YAG_VERSION);return 0;}
        else if (!strcmp(argv[i],"--help") || !strcmp(argv[i],"-h")) {usage(stdout);return 0;}
        else if (i==1 && !strcmp(argv[i],"init")) init=1;
        else if (!strcmp(argv[i],"--check") && !init) check=1;
        else if (!strcmp(argv[i],"--config") && value) {file=value;i++;}
        else if (!strcmp(argv[i],"--upstream") && value && init) {upstream=value;i++;}
        else {fprintf(stderr,"Unknown or incomplete option: %s\n\n",argv[i]);usage(stderr);return 2;}
    }
    signal(SIGPIPE, SIG_IGN);
    if (curl_global_init(CURL_GLOBAL_DEFAULT)) return 1;
    char standard[PATH_MAX];
    int have_standard=!startup_default_config(standard,sizeof standard);
    if (init) {
        if (!file && !have_standard) {fputs("Set HOME or pass --config FILE\n",stderr);return 1;}
        if (startup_init(file?file:standard,upstream)) return 1;
        puts("Start the gateway with: yag");
        printf("Sign in to the Console with the YAG_API_KEY stored in that file.\n");
        return 0;
    }
    /* A key in the environment means a service manager already configured YAG:
     * a personal file must not leak settings into it. */
    const char *key=getenv("YAG_API_KEY"),*named=getenv("YAG_CONFIG");
    if (!file && ((named && *named) || ((!key || !*key) && have_standard && !access(standard,F_OK)))) file=standard;
    if (file && startup_load_file(file)) return 1;
    startup_find_console();
    yag_config config;
    if (config_load(&config)) return 1;
    int rc=check?startup_check(&config):server_run(&config);
    curl_global_cleanup();
    config_free(&config);
    return rc ? 1 : 0;
}
