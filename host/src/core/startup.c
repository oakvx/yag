#include "startup.h"
#include "yyjson.h"
#include <arpa/inet.h>
#include <ctype.h>
#include <curl/curl.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_CONFIG_BYTES (64*1024)
#define FIRST_PORT 8080
#define LAST_PORT 8099

int startup_default_config(char *path,size_t size) {
    const char *explicit=getenv("YAG_CONFIG"),*base=getenv("XDG_CONFIG_HOME"),*home=getenv("HOME");
    int n;
    if(explicit && *explicit)n=snprintf(path,size,"%s",explicit);
    else if(base && *base=='/')n=snprintf(path,size,"%s/yag/yag.env",base);
    else if(home && *home=='/')n=snprintf(path,size,"%s/.config/yag/yag.env",home);
    else return -1;
    return n>0 && (size_t)n<size?0:-1;
}
/* The file holds the administrator key: refuse one that others could read or
 * that someone else could have written. */
static char *read_private(const char *path) {
    int fd=open(path,O_RDONLY|O_CLOEXEC);
    struct stat st;
    if(fd<0){fprintf(stderr,"Cannot open %s: %s\n",path,strerror(errno));return NULL;}
    if(fstat(fd,&st) || !S_ISREG(st.st_mode) || (st.st_uid!=geteuid() && st.st_uid!=0)
        || (st.st_mode&(S_IWGRP|S_IRWXO)) || st.st_size>MAX_CONFIG_BYTES) {
        fprintf(stderr,"%s must be a regular file of at most 64 KiB, owned by you and closed to other users (chmod 600)\n",path);
        close(fd);return NULL;
    }
    size_t size=(size_t)st.st_size,used=0;
    char *text=malloc(size+1);
    while(text && used<size) {
        ssize_t n=read(fd,text+used,size-used);
        if(n<0 && errno==EINTR)continue;
        if(n<=0)break;
        used+=(size_t)n;
    }
    close(fd);
    if(!text)return NULL;
    text[used]=0;
    if(strlen(text)!=used){fprintf(stderr,"%s contains a NUL byte\n",path);free(text);return NULL;}
    return text;
}
int startup_load_file(const char *path) {
    char *text=read_private(path),*next=text;
    int result=text?0:-1;
    for(unsigned number=1;next && *next && !result;number++) {
        char *line=next,*end=strchr(line,'\n');
        next=end?end+1:NULL;
        if(!end)end=line+strlen(line);
        while(end>line && isspace((unsigned char)end[-1]))end--;
        *end=0;
        while(*line==' ' || *line=='\t')line++;
        if(!strncmp(line,"export ",7))line+=7;
        if(!*line || *line=='#')continue;
        char *equals=strchr(line,'='),*value=equals?equals+1:NULL;
        size_t name=0;
        while(line[name]=='_' || isupper((unsigned char)line[name]) || isdigit((unsigned char)line[name]))name++;
        /* Report the position only: the rest of the line may be a secret. */
        if(!equals || line+name!=equals || strncmp(line,"YAG_",4)) {
            fprintf(stderr,"%s:%u: expected YAG_NAME=value\n",path,number);result=-1;break;
        }
        *equals=0;
        if(end-value>=2 && (*value=='"' || *value=='\'') && end[-1]==*value){end[-1]=0;value++;}
        if(setenv(line,value,0))result=-1;
    }
    free(text);
    return result;
}

static int has_console(const char *directory) {
    char index[PATH_MAX];
    int n=snprintf(index,sizeof index,"%s/index.html",directory);
    return n>0 && (size_t)n<sizeof index && !access(index,R_OK);
}
int startup_console_available(const yag_config *cfg) {return has_console(cfg->assets);}
void startup_find_console(void) {
    const char *configured=getenv("YAG_ASSETS");
    if((configured && *configured) || has_console("console/dist"))return;
    char self[PATH_MAX],candidate[PATH_MAX];
    ssize_t n=readlink("/proc/self/exe",self,sizeof self-1);
    if(n<=0)return;
    self[n]=0;
    char *slash=strrchr(self,'/');
    if(!slash)return;
    *slash=0;
    const char *const places[]={"console/dist","../share/yag/console/dist",NULL};
    for(int i=0;places[i];i++) {
        int length=snprintf(candidate,sizeof candidate,"%s/%s",self,places[i]);
        if(length>0 && (size_t)length<sizeof candidate && has_console(candidate)) {
            setenv("YAG_ASSETS",candidate,1);return;
        }
    }
}

typedef struct { char *bytes; size_t size; } listing;
static size_t collect(void *ctx,long status,const char *type,const char *data,size_t len) {
    (void)status;(void)type;
    listing *out=ctx;
    if(len>1024*1024-out->size)return 0;
    char *next=realloc(out->bytes,out->size+len+1);
    if(!next)return 0;
    out->bytes=next;memcpy(next+out->size,data,len);out->size+=len;next[out->size]=0;
    return len;
}
/* Returns how many models the backend lists, or -1 when it is not usable. */
static int count_models(const yag_config *cfg,int *rc,long *status) {
    listing found={0};
    int count=-1;
    *status=0;
    *rc=upstream_perform(cfg,"/models",NULL,0,collect,&found,status,-1);
    if(*rc==CURLE_OK && *status==200) {
        yyjson_doc *doc=yyjson_read(found.bytes?found.bytes:"",found.size,0);
        yyjson_val *data=yyjson_obj_get(yyjson_doc_get_root(doc),"data");
        if(yyjson_is_arr(data))count=(int)yyjson_arr_size(data);
        yyjson_doc_free(doc);
    }
    free(found.bytes);
    return count;
}
static int port_free(int port) {
    int fd=socket(AF_INET,SOCK_STREAM,0),yes=1;
    if(fd<0)return 0;
    struct sockaddr_in address={.sin_family=AF_INET,.sin_port=htons((unsigned short)port)};
    address.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&yes,sizeof yes);
    int ok=!bind(fd,(struct sockaddr *)&address,sizeof address) && !listen(fd,1);
    close(fd);
    return ok;
}
static int make_parents(const char *path) {
    char copy[PATH_MAX];
    int n=snprintf(copy,sizeof copy,"%s",path);
    if(n<=0 || (size_t)n>=sizeof copy)return -1;
    for(char *p=copy+1;*p;p++)if(*p=='/') {
        *p=0;
        if(mkdir(copy,0700) && errno!=EEXIST)return -1;
        *p='/';
    }
    return 0;
}
static int random_key(char key[65]) {
    unsigned char bytes[32];
    FILE *source=fopen("/dev/urandom","rb");
    int ok=source && fread(bytes,1,sizeof bytes,source)==sizeof bytes;
    if(source)fclose(source);
    for(int i=0;ok && i<32;i++)snprintf(key+i*2,3,"%02x",bytes[i]);
    return ok?0:-1;
}
/* Creates a private "state" directory beside the configuration, where the
 * Console keeps client keys and providers. Writes its absolute path. */
static int make_state(const char *path,char state[PATH_MAX]) {
    char parent[PATH_MAX],resolved[PATH_MAX];
    snprintf(parent,sizeof parent,"%s",path);
    char *slash=strrchr(parent,'/');
    if(slash)slash[slash==parent]=0;
    else snprintf(parent,sizeof parent,".");
    if(!realpath(parent,resolved) || strpbrk(resolved,"\r\n"))return -1;
    int n=snprintf(state,PATH_MAX,"%s/state",resolved);
    if(n<=0 || n>=PATH_MAX-32)return -1;
    return mkdir(state,0700) && errno!=EEXIST?-1:0;
}
int startup_init(const char *path,const char *upstream) {
    static const struct { const char *name,*url; } local[]={
        {"Ollama","http://127.0.0.1:11434/v1"},{"LM Studio","http://127.0.0.1:1234/v1"},
        {"an OpenAI-compatible server","http://127.0.0.1:8000/v1"},{"llama.cpp","http://127.0.0.1:8080/v1"}};
    if(!upstream) {
        /* Only fixed loopback addresses are tried; no network is scanned. */
        for(size_t i=0;i<sizeof local/sizeof *local && !upstream;i++) {
            yag_config probe={.upstream=local[i].url,.upstream_key="",.timeout=2};
            int rc;long status;
            int models=count_models(&probe,&rc,&status);
            if(models<0)continue;
            upstream=local[i].url;
            printf("Found %s at %s with %d model%s.\n",local[i].name,upstream,models,models==1?"":"s");
        }
        if(!upstream) {
            upstream=local[0].url;
            printf("No running inference server found. Using Ollama's address: %s\n",upstream);
        }
    } else if((strncmp(upstream,"http://",7) && strncmp(upstream,"https://",8))
        || strpbrk(upstream,"\r\n?#\"' ") || upstream[strlen(upstream)-1]=='/') {
        fputs("The backend must be an HTTP(S) base URL without a trailing slash, for example http://127.0.0.1:11434/v1\n",stderr);
        return -1;
    }
    int port=FIRST_PORT;
    while(port<LAST_PORT && !port_free(port))port++;
    char key[65];
    if(random_key(key)){fputs("Cannot generate a random key\n",stderr);return -1;}
    char state[PATH_MAX];
    /* O_EXCL alone decides whether the file exists: a separate check could race. */
    int fd=make_parents(path)?-1:open(path,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    if(fd<0 && errno==EEXIST) {
        fprintf(stderr,"%s already exists and was left unchanged\n",path);return -1;
    }
    FILE *file=fd<0 || make_state(path,state)?NULL:fdopen(fd,"w");
    if(!file) {
        fprintf(stderr,"Cannot create %s: %s\n",path,strerror(errno));
        if(fd>=0){close(fd);unlink(path);}
        return -1;
    }
    int written=fprintf(file,
        "# YAG configuration. Keep this file private: it contains the administrator key.\n"
        "# Every setting is described in README.md; environment variables take precedence.\n"
        "YAG_API_KEY=%s\n"
        "YAG_UPSTREAM_URL=%s\n"
        "# Credential for the inference server, only if it requires one.\n"
        "#YAG_UPSTREAM_KEY=\n"
        "YAG_BIND=127.0.0.1\n"
        "YAG_PORT=%d\n"
        "# Local models can take minutes to answer a long coding prompt.\n"
        "YAG_TIMEOUT=1800\n"
        "# Long conversations with screenshots exceed the 1 MiB default.\n"
        "YAG_MAX_BODY_BYTES=8388608\n"
        "# Client keys and providers added from the Console.\n"
        "YAG_CLIENT_STORE=%s/clients.json\n"
        "YAG_PROVIDER_STORE=%s/providers.json\n",key,upstream,port,state,state);
    /* On its standard port the backend is Ollama: let the Console manage models. */
    const char *ollama=strstr(upstream,":11434/v1");
    if(written>=0 && ollama && !strcmp(ollama,":11434/v1"))
        written=fprintf(file,"YAG_OLLAMA_ADMIN_URL=%.*s\n",(int)(ollama-upstream)+6,upstream);
    if(fclose(file) || written<0){fprintf(stderr,"Cannot write %s\n",path);unlink(path);return -1;}
    printf("Created %s\n",path);
    if(port!=FIRST_PORT)printf("Port %d is in use, so YAG will listen on %d.\n",FIRST_PORT,port);
    return 0;
}

int startup_check(const yag_config *cfg) {
    int rc;long status;
    int models=count_models(cfg,&rc,&status),console=startup_console_available(cfg);
    printf("Listen address: %s:%s\n",cfg->bind,cfg->port);
    printf("Console:        %s\n",console?cfg->assets:"not found; set YAG_ASSETS to a built console/dist");
    if(models>=0)printf("Backend:        reachable, %d model%s\n",models,models==1?"":"s");
    else if(rc!=CURLE_OK)printf("Backend:        unreachable (%s)\n",curl_easy_strerror((CURLcode)rc));
    else if(status==401 || status==403)printf("Backend:        rejected YAG_UPSTREAM_KEY (HTTP %ld)\n",status);
    else printf("Backend:        /models returned HTTP %ld; check YAG_UPSTREAM_URL\n",status);
    if(!models)puts("                Install a model before sending requests, for example: ollama pull qwen3:4b");
    return models>0?0:-1;
}
