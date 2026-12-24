#include "chat_adapter.h"
#include <curl/curl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#define MAX_ERROR_BODY (64*1024)
typedef struct { yag_upstream_write write; void *ctx; chat_outcome *out; } tap;

static size_t receive(void *ctx,long status,const char *type,const char *data,size_t len) {
    tap *t=ctx;
    if(status>=200 && status<300)return t->write(t->ctx,status,type,data,len);
    chat_outcome *out=t->out;
    size_t keep=MAX_ERROR_BODY-out->size;
    if(keep>len)keep=len;
    if(keep) {
        char *next=realloc(out->body,out->size+keep+1);
        if(!next)return 0;
        out->body=next;
        memcpy(next+out->size,data,keep);
        out->size+=keep;next[out->size]=0;
    }
    return len;
}
void copy_text(char *dst,size_t size,const char *src) {
    size_t n=strlen(src);
    if(n>=size) {
        n=size-1;
        while(n && ((unsigned char)src[n]&0xC0)==0x80)n--;
    }
    memcpy(dst,src,n);dst[n]=0;
}
static const char *text(yyjson_val *v) {
    return yyjson_is_str(v) && strlen(yyjson_get_str(v))==yyjson_get_len(v)?yyjson_get_str(v):NULL;
}
static void explain(chat_outcome *out) {
    yyjson_doc *doc=out->body?yyjson_read(out->body,out->size,0):NULL;
    yyjson_val *root=yyjson_doc_get_root(doc),*error=yyjson_obj_get(root,"error");
    const char *found=text(yyjson_obj_get(error,"message"));
    out->structured=yyjson_is_obj(error);
    if(!found)found=text(error);
    if(!found)found=text(yyjson_obj_get(root,"message"));
    if(!found)found=text(yyjson_obj_get(root,"detail"));
    if(found)copy_text(out->message,sizeof out->message,found);
    yyjson_doc_free(doc);
}
static int mentions(const char *haystack,const char *word) {
    size_t n=strlen(word);
    for(;*haystack;haystack++)if(!strncasecmp(haystack,word,n))return 1;
    return 0;
}
/* Coding agents always ask for some reasoning effort, but a runtime may refuse
 * the hint for a model that cannot think. Nothing was generated in that case. */
static char *without_effort(const char *json) {
    yyjson_doc *source=yyjson_read(json,strlen(json),0);
    yyjson_mut_doc *doc=source?yyjson_doc_mut_copy(source,NULL):NULL;
    char *result=NULL;
    if(yyjson_mut_obj_remove_key(yyjson_mut_doc_get_root(doc),"reasoning_effort"))
        result=yyjson_mut_write(doc,0,NULL);
    yyjson_mut_doc_free(doc);yyjson_doc_free(source);
    return result;
}
static void attempt(const yag_config *cfg,const char *model,const char *json,
                    yag_upstream_write write,void *ctx,int cancel_fd,chat_outcome *out) {
    memset(out,0,sizeof *out);
    tap t={.write=write,.ctx=ctx,.out=out};
    out->rc=upstream_for_model(cfg,model,"/chat/completions",json,strlen(json),
        receive,&t,&out->status,cancel_fd);
    explain(out);
}
void chat_exchange(const yag_config *cfg,const char *model,const char *json,
                   yag_upstream_write write,void *ctx,int cancel_fd,chat_outcome *out) {
    attempt(cfg,model,json,write,ctx,cancel_fd,out);
    if(out->rc!=CURLE_OK || out->status!=400
        || !(mentions(out->message,"thinking") || mentions(out->message,"reasoning")))return;
    char *retry=without_effort(json);
    if(!retry)return;
    chat_outcome_free(out);
    attempt(cfg,model,retry,write,ctx,cancel_fd,out);
    free(retry);
}
void chat_outcome_free(chat_outcome *out) {free(out->body);out->body=NULL;out->size=0;}
int chat_credential_rejected(const chat_outcome *out) {
    return out->rc==CURLE_OK && (out->status==401 || out->status==403);
}
const char *chat_reasoning(yyjson_val *message) {
    const char *value=text(yyjson_obj_get(message,"reasoning_content"));
    if(!value || !*value)value=text(yyjson_obj_get(message,"reasoning"));
    return value && *value?value:NULL;
}
int chat_usage_read(yyjson_val *usage,chat_usage *out) {
    if(!usage || yyjson_is_null(usage))return 1;
    yyjson_val *in=yyjson_obj_get(usage,"prompt_tokens"),*gen=yyjson_obj_get(usage,"completion_tokens");
    yyjson_val *total=yyjson_obj_get(usage,"total_tokens");
    yyjson_val *cached=yyjson_obj_get(yyjson_obj_get(usage,"prompt_tokens_details"),"cached_tokens");
    if(!yyjson_is_int(in) || !yyjson_is_int(gen) || yyjson_get_sint(in)<0 || yyjson_get_sint(gen)<0)return 0;
    out->known=1;
    out->input=yyjson_get_sint(in);out->output=yyjson_get_sint(gen);
    out->total=yyjson_is_int(total) && yyjson_get_sint(total)>=0?
        yyjson_get_sint(total):out->input+out->output;
    out->has_cached=yyjson_is_int(cached) && yyjson_get_sint(cached)>=0
        && yyjson_get_sint(cached)<=out->input;
    out->cached=out->has_cached?yyjson_get_sint(cached):0;
    return 1;
}
