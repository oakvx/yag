#include "anthropic.h"
#include <curl/curl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define MAX_SSE_BYTES (4*1024*1024)
#define MAX_TOOLS 32
#define PING_SECONDS 5
enum { NO_BLOCK, TEXT, THINKING };
typedef struct { char *p; size_t n, cap; } buffer;
typedef struct { buffer id, name, arguments; int used; } tool;
typedef struct {
    int fd, sent, failed, done, finished, visible_thinking;
    int open, finish_reason, block_index;
    chat_usage usage;
    time_t last_event;
    char error[512];
    size_t received;
    char message_id[37];
    const char *model;
    buffer line, data;
    tool tools[MAX_TOOLS];
} stream;

static const char *valstr(yyjson_val *v) {
    if(!yyjson_is_str(v))return NULL;
    const char *p=yyjson_get_str(v);
    return p && strlen(p)==yyjson_get_len(v)?p:NULL;
}
static int append(buffer *b,const char *data,size_t n) {
    if(n>MAX_SSE_BYTES || b->n>MAX_SSE_BYTES-n)return 0;
    if(n+1>SIZE_MAX-b->n)return 0;
    size_t wanted=b->n+n+1;
    if(wanted>b->cap) {
        size_t cap=b->cap?b->cap:128;
        while(cap<wanted)cap=(cap>MAX_SSE_BYTES/2)?MAX_SSE_BYTES+1:cap*2;
        char *p=realloc(b->p,cap);if(!p)return 0;
        b->p=p;b->cap=cap;
    }
    memcpy(b->p+b->n,data,n);
    b->n+=n;b->p[b->n]=0;
    return 1;
}
static void reset(buffer *b) {b->n=0;if(b->p)b->p[0]=0;}
static int emit(stream *s,const char *name,yyjson_mut_doc *doc,yyjson_mut_val *obj) {
    int ok=0;
    if(obj && yyjson_mut_obj_add_str(doc,obj,"type",name)) {
        yyjson_mut_doc_set_root(doc,obj);
        char *json=yyjson_mut_write(doc,0,NULL);
        if(json) {
            char head[128];
            int n=snprintf(head,sizeof head,"event: %s\ndata: ",name);
            ok=n>0 && (size_t)n<sizeof head
                && send_all(s->fd,head,(size_t)n)==0
                && send_all(s->fd,json,strlen(json))==0
                && send_all(s->fd,"\n\n",2)==0;
            free(json);
        }
    }
    yyjson_mut_doc_free(doc);
    if(ok)s->last_event=time(NULL);
    else s->failed=1;
    return ok;
}
static int begin_message(stream *s) {
    if(s->sent)return 1;
    static const char header[]="HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
    if(send_all(s->fd,header,sizeof header-1)){s->failed=1;return 0;}
    s->sent=1;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);
    if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d),*m=yyjson_mut_obj_add_obj(d,o,"message");
    yyjson_mut_obj_add_strcpy(d,m,"id",s->message_id);
    yyjson_mut_obj_add_str(d,m,"type","message");
    yyjson_mut_obj_add_str(d,m,"role","assistant");
    yyjson_mut_obj_add_strcpy(d,m,"model",s->model);
    yyjson_mut_obj_add_arr(d,m,"content");
    yyjson_mut_obj_add_null(d,m,"stop_reason");
    yyjson_mut_obj_add_null(d,m,"stop_sequence");
    yyjson_mut_val *usage=yyjson_mut_obj_add_obj(d,m,"usage");
    yyjson_mut_obj_add_sint(d,usage,"input_tokens",0);
    yyjson_mut_obj_add_sint(d,usage,"output_tokens",0);
    return emit(s,"message_start",d,o);
}
static int block_stop(stream *s) {
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d);
    yyjson_mut_obj_add_int(d,o,"index",s->block_index++);
    return emit(s,"content_block_stop",d,o);
}
/* Text and thinking alternate freely; each change closes the current block. */
static int open_block(stream *s,int kind) {
    if(s->open==kind)return 1;
    if(s->open!=NO_BLOCK && !block_stop(s))return 0;
    s->open=NO_BLOCK;
    if(kind==NO_BLOCK)return 1;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d);
    yyjson_mut_obj_add_int(d,o,"index",s->block_index);
    yyjson_mut_val *part=yyjson_mut_obj_add_obj(d,o,"content_block");
    yyjson_mut_obj_add_str(d,part,"type",kind==TEXT?"text":"thinking");
    yyjson_mut_obj_add_str(d,part,kind==TEXT?"text":"thinking","");
    /* A signature proves Anthropic produced the block. It stays empty. */
    if(kind==THINKING)yyjson_mut_obj_add_str(d,part,"signature","");
    s->open=kind;
    return emit(s,"content_block_start",d,o);
}
static int block_delta(stream *s,int kind,const char *text) {
    if(!open_block(s,kind))return 0;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d);
    yyjson_mut_obj_add_int(d,o,"index",s->block_index);
    yyjson_mut_val *delta=yyjson_mut_obj_add_obj(d,o,"delta");
    yyjson_mut_obj_add_str(d,delta,"type",kind==TEXT?"text_delta":"thinking_delta");
    yyjson_mut_obj_add_strcpy(d,delta,kind==TEXT?"text":"thinking",text);
    return emit(s,"content_block_delta",d,o);
}
/* Hidden reasoning and buffered tool arguments can take minutes on a local
 * model. Pings keep the client from treating that silence as a dead stream. */
static int ping(stream *s) {
    if(time(NULL)-s->last_event<PING_SECONDS)return 1;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);
    return d && emit(s,"ping",d,yyjson_mut_obj(d));
}
static int tool_start(stream *s,tool *t) {
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d);
    yyjson_mut_obj_add_int(d,o,"index",s->block_index);
    yyjson_mut_val *part=yyjson_mut_obj_add_obj(d,o,"content_block");
    yyjson_mut_obj_add_str(d,part,"type","tool_use");
    yyjson_mut_obj_add_strcpy(d,part,"id",t->id.p);
    yyjson_mut_obj_add_strcpy(d,part,"name",t->name.p);
    yyjson_mut_obj_add_obj(d,part,"input");
    return emit(s,"content_block_start",d,o);
}
static int tool_delta(stream *s,tool *t) {
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d);
    yyjson_mut_obj_add_int(d,o,"index",s->block_index);
    yyjson_mut_val *delta=yyjson_mut_obj_add_obj(d,o,"delta");
    yyjson_mut_obj_add_str(d,delta,"type","input_json_delta");
    yyjson_mut_obj_add_strcpy(d,delta,"partial_json",t->arguments.n?t->arguments.p:"{}");
    return emit(s,"content_block_delta",d,o);
}
static int finish_message(stream *s) {
    if(!open_block(s,NO_BLOCK))return 0;
    int tools=0,truncated=s->finish_reason==2;
    for(int i=0;i<MAX_TOOLS;i++)if(s->tools[i].used) {
        tool *t=&s->tools[i];
        /* Calls without parameters may stream no arguments at all. */
        yyjson_doc *parsed=t->arguments.n?yyjson_read(t->arguments.p,t->arguments.n,0):NULL;
        int valid=t->id.n && t->name.n && (!t->arguments.n || yyjson_is_obj(yyjson_doc_get_root(parsed)));
        yyjson_doc_free(parsed);
        /* The token limit cut this call short: never run half a command. */
        if((!valid || !t->arguments.n) && truncated)continue;
        if(!valid)return 0;
        if(!tool_start(s,t) || !tool_delta(s,t) || !block_stop(s))return 0;
        tools++;
    }
    const char *stop=truncated?"max_tokens":s->finish_reason==4?"refusal":tools?"tool_use":"end_turn";
    if(!tools && s->finish_reason==3)return 0;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    yyjson_mut_val *o=yyjson_mut_obj(d),*delta=yyjson_mut_obj_add_obj(d,o,"delta");
    yyjson_mut_obj_add_str(d,delta,"stop_reason",stop);
    yyjson_mut_obj_add_null(d,delta,"stop_sequence");
    /* Totals are only known now, so they replace the zeros of message_start. */
    anthropic_usage(d,o,&s->usage);
    if(!emit(s,"message_delta",d,o))return 0;
    d=yyjson_mut_doc_new(NULL);if(!d)return 0;
    o=yyjson_mut_obj(d);
    return emit(s,"message_stop",d,o);
}
static int process_event(stream *s) {
    if(!s->data.n)return 1;
    if(!strcmp(s->data.p,"[DONE]")) {
        if(s->done || !s->finished)return 0;
        s->done=1;
        return finish_message(s);
    }
    yyjson_doc *doc=yyjson_read(s->data.p,s->data.n,0);
    yyjson_val *root=doc?yyjson_doc_get_root(doc):NULL;
    yyjson_val *choices=yyjson_obj_get(root,"choices");
    yyjson_val *error=yyjson_obj_get(root,"error");
    int ok=0;
    if(error) {
        const char *message=valstr(yyjson_obj_get(error,"message"));
        if(!message)message=valstr(error);
        if(message)copy_text(s->error,sizeof s->error,message);
        goto end;
    }
    if(!yyjson_is_obj(root) || !chat_usage_read(yyjson_obj_get(root,"usage"),&s->usage))goto end;
    if(!yyjson_is_arr(choices) || yyjson_arr_size(choices)>1)goto end;
    if(!yyjson_arr_size(choices)){ok=1;goto end;}
    yyjson_val *choice=yyjson_arr_get(choices,0),*delta=yyjson_obj_get(choice,"delta");
    if(!yyjson_is_obj(delta))goto end;
    yyjson_val *role=yyjson_obj_get(delta,"role"),*content=yyjson_obj_get(delta,"content");
    if(role && !yyjson_is_null(role) && !yyjson_equals_str(role,"assistant"))goto end;
    const char *thought=s->visible_thinking?chat_reasoning(delta):NULL;
    if(thought && !block_delta(s,THINKING,thought))goto end;
    if(content && !yyjson_is_null(content)) {
        const char *text=valstr(content);
        if(!text || (*text && s->finished))goto end;
        if(*text && !block_delta(s,TEXT,text))goto end;
    }
    yyjson_val *calls=yyjson_obj_get(delta,"tool_calls");
    if(calls && !yyjson_is_null(calls)) {
        if(!yyjson_is_arr(calls) || s->finished)goto end;
        size_t i,n;yyjson_val *call;
        yyjson_arr_foreach(calls,i,n,call) {
            yyjson_val *idx=yyjson_obj_get(call,"index");
            if(!yyjson_is_int(idx) || yyjson_get_sint(idx)<0 || yyjson_get_sint(idx)>=MAX_TOOLS)goto end;
            int j=(int)yyjson_get_sint(idx);
            tool *t=&s->tools[j];t->used=1;
            yyjson_val *id=yyjson_obj_get(call,"id"),*fn=yyjson_obj_get(call,"function");
            yyjson_val *type=yyjson_obj_get(call,"type");
            if(type && !yyjson_is_null(type) && !yyjson_equals_str(type,"function"))goto end;
            /* Some runtimes repeat the complete ID in every fragment. */
            if(id && !yyjson_is_null(id) && (!valstr(id) || ((!t->id.n || strcmp(t->id.p,yyjson_get_str(id)))
                && !append(&t->id,yyjson_get_str(id),yyjson_get_len(id)))))goto end;
            if(fn) {
                yyjson_val *name=yyjson_obj_get(fn,"name"),*args=yyjson_obj_get(fn,"arguments");
                if(name && !yyjson_is_null(name) && (!valstr(name) || !append(&t->name,yyjson_get_str(name),yyjson_get_len(name))))goto end;
                if(args && !yyjson_is_null(args) && (!valstr(args) || !append(&t->arguments,yyjson_get_str(args),yyjson_get_len(args))))goto end;
            }
        }
    }
    yyjson_val *finish=yyjson_obj_get(choice,"finish_reason");
    if(finish && !yyjson_is_null(finish)) {
        if(yyjson_equals_str(finish,"stop"))s->finish_reason=1;
        else if(yyjson_equals_str(finish,"length"))s->finish_reason=2;
        else if(yyjson_equals_str(finish,"tool_calls"))s->finish_reason=3;
        else if(yyjson_equals_str(finish,"content_filter"))s->finish_reason=4;
        else goto end;
        s->finished=1;
    }
    ok=1;
end:
    yyjson_doc_free(doc);
    return ok;
}
static int line_received(stream *s) {
    size_t n=s->line.n;
    if(n && s->line.p[n-1]=='\r')s->line.p[--n]=0;
    int ok=1;
    if(!n) {
        ok=process_event(s);
        reset(&s->data);
    } else if(n>=5 && !memcmp(s->line.p,"data:",5)) {
        const char *p=s->line.p+5;if(*p==' ')p++;
        if(s->data.n && !append(&s->data,"\n",1))ok=0;
        else if(!append(&s->data,p,strlen(p)))ok=0;
    }
    reset(&s->line);
    return ok;
}
static size_t receive(void *context,long status,const char *content_type,const char *bytes,size_t len) {
    stream *s=context;
    (void)status; /* chat_exchange() delivers successful bodies only. */
    if(strncmp(content_type,"text/event-stream",17))return 0;
    if(!begin_message(s))return 0;
    if(len>MAX_SSE_BYTES || s->received>MAX_SSE_BYTES-len)return 0;
    s->received+=len;
    for(size_t i=0;i<len;i++) {
        if(s->done)return 0;
        if(bytes[i]=='\n') {
            if(!line_received(s))return 0;
        } else if(!append(&s->line,bytes+i,1))return 0;
    }
    return s->done || ping(s)?len:0;
}
static void streaming_error(stream *s,const char *message) {
    if(!s->sent)return;
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);if(!d)return;
    yyjson_mut_val *o=yyjson_mut_obj(d),*error=yyjson_mut_obj_add_obj(d,o,"error");
    yyjson_mut_obj_add_str(d,error,"type","api_error");
    yyjson_mut_obj_add_strcpy(d,error,"message",message);
    emit(s,"error",d,o);
}
void anthropic_stream_handle(int fd,const yag_config *cfg,const char *model,const char *request,int visible_thinking) {
    stream *s=calloc(1,sizeof *s);
    if(!s){anthropic_error(fd,500,"Out of memory");return;}
    s->fd=fd;s->model=model;s->visible_thinking=visible_thinking;
    unsigned char entropy[16];FILE *f=fopen("/dev/urandom","rb");
    int ok=f && fread(entropy,1,sizeof entropy,f)==sizeof entropy;
    if(f)fclose(f);
    if(!ok){anthropic_error(fd,500,"Cannot generate message ID");goto done;}
    memcpy(s->message_id,"msg_",4);
    for(int i=0;i<16;i++)snprintf(s->message_id+4+i*2,3,"%02x",entropy[i]);
    chat_outcome outcome;
    chat_exchange(cfg,model,request,receive,s,fd,&outcome);
    if(s->sent) {
        if(outcome.rc!=CURLE_OK || !s->done || s->line.n || s->data.n || s->failed)
            streaming_error(s,s->error[0]?s->error:"Upstream stream failed or ended before completion");
    } else anthropic_upstream_error(fd,&outcome);
    chat_outcome_free(&outcome);
done:
    free(s->line.p);free(s->data.p);
    for(int i=0;i<MAX_TOOLS;i++) {
        free(s->tools[i].id.p);free(s->tools[i].name.p);
        free(s->tools[i].arguments.p);
    }
    free(s);
}
