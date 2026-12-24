#include "yag.h"
#include "yyjson.h"
#include "anthropic.h"
#include <curl/curl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_RESPONSE_BYTES (4*1024*1024)
typedef struct { char *bytes; size_t size; } response_buffer;

static int string_value(yyjson_val *v) {
    return yyjson_is_str(v) && yyjson_get_len(v)==strlen(yyjson_get_str(v));
}
static int permitted(yyjson_val *object,const char *const *names) {
    if(!yyjson_is_obj(object))return 0;
    yyjson_obj_iter iterator=yyjson_obj_iter_with(object);
    yyjson_val *key;
    while((key=yyjson_obj_iter_next(&iterator))) {
        int found=0;
        for(size_t i=0;names[i];i++)if(yyjson_equals_str(key,names[i])){found=1;break;}
        if(!found)return 0;
    }
    return 1;
}
void anthropic_error(int fd,int status,const char *message) {
    const char *type=status==400?"invalid_request_error":status==404?"not_found_error":
        status==413?"request_too_large":status==429?"rate_limit_error":status==503?"overloaded_error":"api_error";
    yyjson_mut_doc *doc=yyjson_mut_doc_new(NULL);
    yyjson_mut_val *root=doc?yyjson_mut_obj(doc):NULL,*error=NULL;
    char *json=NULL;
    if(root && yyjson_mut_obj_add_str(doc,root,"type","error") && (error=yyjson_mut_obj_add_obj(doc,root,"error"))
        && yyjson_mut_obj_add_str(doc,error,"type",type) && yyjson_mut_obj_add_str(doc,error,"message",message)) {
        yyjson_mut_doc_set_root(doc,root);
        json=yyjson_mut_write(doc,0,NULL);
    }
    reply(fd,status,"application/json",json?json:
        "{\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Upstream request failed\"}}");
    free(json);yyjson_mut_doc_free(doc);
}
static void bad_upstream(int fd) {anthropic_error(fd,502,"Unsupported or unavailable upstream response");}
/* Say what actually went wrong: a retry cannot fix an unknown model, and
 * clients only compact an overlong conversation when told it is too long. */
void anthropic_upstream_error(int fd,const chat_outcome *out) {
    const char *message=out->message[0]?out->message:NULL;
    if(out->rc==YAG_RESOURCE_BUSY){anthropic_error(fd,503,"Inference pool is at its configured capacity");return;}
    if(out->rc==CURLE_OPERATION_TIMEDOUT){anthropic_error(fd,504,"Upstream timed out");return;}
    if(out->rc!=CURLE_OK){bad_upstream(fd);return;}
    if(chat_credential_rejected(out)) {
        anthropic_error(fd,502,"Inference backend rejected the credential configured in YAG");return;
    }
    if(out->status==400 || out->status==422) {
        char text[600];
        if(message && (strstr(message,"context size") || strstr(message,"context length")
            || strstr(message,"context window"))) {
            snprintf(text,sizeof text,"prompt is too long: %s",message);message=text;
        }
        anthropic_error(fd,400,message?message:"Inference backend rejected the request");return;
    }
    if(out->status==404 || out->status==413 || out->status==429) {
        anthropic_error(fd,(int)out->status,message?message:out->status==429?"Upstream rate limit":
            "Inference backend rejected the request");return;
    }
    anthropic_error(fd,502,message?message:"Unsupported or unavailable upstream response");
}
static int cache_hint(yyjson_val *hint) {
    if(!hint)return 1;
    const char *const keys[]={"type","ttl",NULL};
    yyjson_val *type=yyjson_obj_get(hint,"type"),*ttl=yyjson_obj_get(hint,"ttl");
    return permitted(hint,keys) && yyjson_equals_str(type,"ephemeral")
        && (!ttl || yyjson_equals_str(ttl,"5m") || yyjson_equals_str(ttl,"1h"));
}
static char *system_text(yyjson_val *system) {
    if(string_value(system))return strdup(yyjson_get_str(system));
    if(!yyjson_is_arr(system))return NULL;
    size_t total=0,i,n;yyjson_val *block;
    const char *const fields[]={"type","text","cache_control",NULL};
    yyjson_arr_foreach(system,i,n,block) {
        yyjson_val *value=yyjson_obj_get(block,"text");
        if(!permitted(block,fields)
            || !yyjson_equals_str(yyjson_obj_get(block,"type"),"text")
            || !string_value(value) || !cache_hint(yyjson_obj_get(block,"cache_control"))
            || yyjson_get_len(value)>1024*1024-total)return NULL;
        total+=yyjson_get_len(value);
        if(i) {
            if(total>1024*1024-2)return NULL;
            total+=2;
        }
    }
    char *result=malloc(total+1);if(!result)return NULL;
    size_t pos=0;
    yyjson_arr_foreach(system,i,n,block) {
        yyjson_val *value=yyjson_obj_get(block,"text");
        if(i){result[pos++]='\n';result[pos++]='\n';}
        memcpy(result+pos,yyjson_get_str(value),yyjson_get_len(value));
        pos+=yyjson_get_len(value);
    }
    result[pos]=0;
    return result;
}
static char *serialize_value(yyjson_val *value) {
    yyjson_mut_doc *d=yyjson_mut_doc_new(NULL);
    if(!d)return NULL;
    yyjson_mut_val *copied=yyjson_val_mut_copy(d,value);
    if(!copied){yyjson_mut_doc_free(d);return NULL;}
    yyjson_mut_doc_set_root(d,copied);
    char *json=yyjson_mut_write(d,0,NULL);
    yyjson_mut_doc_free(d);
    return json;
}
/* Vision-capable backends accept pictures as Chat image_url parts. */
static int add_image(yyjson_mut_doc *doc,yyjson_mut_val *parts,yyjson_val *item) {
    const char *const keys[]={"type","source","cache_control",NULL};
    const char *const inline_keys[]={"type","media_type","data",NULL},*const url_keys[]={"type","url",NULL};
    const char *const media[]={"image/png","image/jpeg","image/gif","image/webp",NULL};
    yyjson_val *source=yyjson_obj_get(item,"source"),*kind=yyjson_obj_get(source,"type");
    if(!permitted(item,keys) || !cache_hint(yyjson_obj_get(item,"cache_control")))return 0;
    yyjson_mut_val *part=yyjson_mut_obj(doc),*image=yyjson_mut_obj(doc);
    if(!part || !image || !yyjson_mut_obj_add_str(doc,part,"type","image_url"))return 0;
    if(yyjson_equals_str(kind,"base64")) {
        yyjson_val *type=yyjson_obj_get(source,"media_type"),*data=yyjson_obj_get(source,"data");
        const char *found=NULL;
        for(int i=0;media[i];i++)if(yyjson_equals_str(type,media[i]))found=media[i];
        if(!permitted(source,inline_keys) || !found || !string_value(data) || !yyjson_get_len(data))return 0;
        size_t size=yyjson_get_len(data)+64;
        char *url=malloc(size);
        if(!url)return 0;
        snprintf(url,size,"data:%s;base64,%s",found,yyjson_get_str(data));
        int ok=yyjson_mut_obj_add_strcpy(doc,image,"url",url);
        free(url);
        if(!ok)return 0;
    } else {
        yyjson_val *url=yyjson_obj_get(source,"url");
        if(!yyjson_equals_str(kind,"url") || !permitted(source,url_keys) || !string_value(url)
            || strncmp(yyjson_get_str(url),"https://",8)
            || !yyjson_mut_obj_add_val(doc,image,"url",yyjson_val_mut_copy(doc,url)))return 0;
    }
    return yyjson_mut_obj_add_val(doc,part,"image_url",image) && yyjson_mut_arr_add_val(parts,part);
}
static int is_image(yyjson_val *item) {return yyjson_equals_str(yyjson_obj_get(item,"type"),"image");}
static int is_thinking(yyjson_val *item) {
    yyjson_val *type=yyjson_obj_get(item,"type");
    return yyjson_equals_str(type,"thinking") || yyjson_equals_str(type,"redacted_thinking");
}
static int add_text(yyjson_mut_doc *doc,yyjson_mut_val *message,yyjson_val *content,int assistant) {
    if(string_value(content))
        return yyjson_mut_obj_add_val(doc,message,"content",yyjson_val_mut_copy(doc,content));
    if(!yyjson_is_arr(content))return 0;
    yyjson_mut_val *parts=yyjson_mut_arr(doc);
    if(!parts)return 0;
    const char *const keys[]={"type","text","cache_control",NULL};
    const char *const call_keys[]={"type","id","name","input","cache_control",NULL};
    yyjson_mut_val *calls=yyjson_mut_arr(doc);
    if(!calls)return 0;
    size_t i,max;yyjson_val *item;
    yyjson_arr_foreach(content,i,max,item) {
        yyjson_val *type=yyjson_obj_get(item,"type"),*value=yyjson_obj_get(item,"text");
        /* Earlier thinking is optional context with no portable Chat field. */
        if(assistant && is_thinking(item))continue;
        if(!assistant && is_image(item)) {if(!add_image(doc,parts,item))return 0;continue;}
        if(yyjson_equals_str(type,"tool_use")) {
            yyjson_val *id=yyjson_obj_get(item,"id"),*name=yyjson_obj_get(item,"name");
            yyjson_val *input=yyjson_obj_get(item,"input");
            if(!permitted(item,call_keys) || !string_value(id) || !yyjson_get_len(id)
                || !string_value(name) || !yyjson_get_len(name) || !yyjson_is_obj(input)
                || !cache_hint(yyjson_obj_get(item,"cache_control")))return 0;
            char *arguments=serialize_value(input);
            if(!arguments)return 0;
            yyjson_mut_val *tool=yyjson_mut_obj(doc),*fn=yyjson_mut_obj(doc);
            int good=tool && fn
                && yyjson_mut_obj_add_str(doc,tool,"type","function")
                && yyjson_mut_obj_add_val(doc,tool,"id",yyjson_val_mut_copy(doc,id))
                && yyjson_mut_obj_add_val(doc,fn,"name",yyjson_val_mut_copy(doc,name))
                && yyjson_mut_obj_add_strcpy(doc,fn,"arguments",arguments)
                && yyjson_mut_obj_add_val(doc,tool,"function",fn)
                && yyjson_mut_arr_add_val(calls,tool);
            free(arguments);
            if(!good)return 0;
            continue;
        }
        if(!permitted(item,keys) || !yyjson_equals_str(type,"text") || !string_value(value)
            || !cache_hint(yyjson_obj_get(item,"cache_control")))return 0;
        yyjson_mut_val *part=yyjson_mut_obj(doc);
        if(!part || !yyjson_mut_obj_add_str(doc,part,"type","text")
            || !yyjson_mut_obj_add_val(doc,part,"text",yyjson_val_mut_copy(doc,value))
            || !yyjson_mut_arr_add_val(parts,part))return 0;
    }
    if(yyjson_mut_arr_size(calls)) {
        if(!yyjson_mut_obj_add_val(doc,message,"tool_calls",calls))return 0;
        return yyjson_mut_arr_size(parts)
            ? yyjson_mut_obj_add_val(doc,message,"content",parts)
            : yyjson_mut_obj_add_null(doc,message,"content");
    }
    if(assistant && !yyjson_mut_arr_size(parts))return yyjson_mut_obj_add_str(doc,message,"content","");
    return yyjson_mut_obj_add_val(doc,message,"content",parts);
}
/* Anthropic tool results must precede optional trailing user text. Preserve
 * their order as Chat tool messages, followed by a normal user message. */
static char *tool_result_text(yyjson_mut_doc *d,yyjson_mut_val *images,yyjson_val *value) {
    if(!value)return strdup("");
    if(string_value(value))return strdup(yyjson_get_str(value));
    if(!yyjson_is_arr(value))return NULL;
    size_t total=0;const char *const keys[]={"type","text","cache_control",NULL};
    size_t i,n;yyjson_val *block;
    yyjson_arr_foreach(value,i,n,block) {
        yyjson_val *text=yyjson_obj_get(block,"text");
        if(is_image(block)) {if(!add_image(d,images,block))return NULL;continue;}
        if(!permitted(block,keys)
            || !yyjson_equals_str(yyjson_obj_get(block,"type"),"text")
            || !string_value(text) || !cache_hint(yyjson_obj_get(block,"cache_control")))return NULL;
        if(yyjson_get_len(text)>=1024*1024-total)return NULL;
        total+=yyjson_get_len(text)+1;
    }
    if(!total && yyjson_arr_size(value))return strdup("(see the attached image)");
    char *joined=malloc(total+1);if(!joined)return NULL;
    size_t pos=0;
    yyjson_arr_foreach(value,i,n,block) {
        yyjson_val *text=yyjson_obj_get(block,"text");
        if(is_image(block))continue;
        if(pos)joined[pos++]='\n';
        size_t length=yyjson_get_len(text);
        memcpy(joined+pos,yyjson_get_str(text),length);pos+=length;
    }
    joined[pos]=0;
    return joined;
}
static int add_tool_results(yyjson_mut_doc *d,yyjson_mut_val *messages,yyjson_val *content) {
    if(!yyjson_is_arr(content) || !yyjson_arr_size(content))return 1;
    yyjson_val *first=yyjson_arr_get(content,0);
    if(!yyjson_equals_str(yyjson_obj_get(first,"type"),"tool_result"))return 1;
    const char *const allowed[]={"type","tool_use_id","content","is_error","cache_control",NULL};
    const char *const text_fields[]={"type","text","cache_control",NULL};
    yyjson_mut_val *user_parts=yyjson_mut_arr(d);
    if(!user_parts)return 0;
    int seen_text=0;
    size_t i,n;yyjson_val *item;
    yyjson_arr_foreach(content,i,n,item) {
        yyjson_val *type=yyjson_obj_get(item,"type");
        if(is_image(item)) {if(!add_image(d,user_parts,item))return 0;seen_text=1;continue;}
        if(yyjson_equals_str(type,"text")) {
            yyjson_val *text=yyjson_obj_get(item,"text");
            if(!permitted(item,text_fields) || !string_value(text)
                || !cache_hint(yyjson_obj_get(item,"cache_control")))return 0;
            seen_text=1;
            yyjson_mut_val *part=yyjson_mut_obj(d);
            if(!part || !yyjson_mut_obj_add_str(d,part,"type","text")
                || !yyjson_mut_obj_add_val(d,part,"text",yyjson_val_mut_copy(d,text))
                || !yyjson_mut_arr_add_val(user_parts,part))return 0;
            continue;
        }
        if(seen_text || !yyjson_equals_str(type,"tool_result"))return 0;
        yyjson_val *id=yyjson_obj_get(item,"tool_use_id");
        yyjson_val *value=yyjson_obj_get(item,"content");
        yyjson_val *is_error=yyjson_obj_get(item,"is_error");
        if(!permitted(item,allowed) || !string_value(id) || !yyjson_get_len(id)
            || (is_error && !yyjson_is_bool(is_error))
            || !cache_hint(yyjson_obj_get(item,"cache_control")))return 0;
        char *text=tool_result_text(d,user_parts,value);
        if(!text)return 0;
        if(is_error && yyjson_get_bool(is_error)) {
            const char *prefix="[Tool execution error]\n";
            size_t p=strlen(prefix),length=strlen(text);
            char *marked=malloc(p+length+1);
            if(!marked){free(text);return 0;}
            memcpy(marked,prefix,p);
            memcpy(marked+p,text,length+1);
            free(text);text=marked;
        }
        yyjson_mut_val *message=yyjson_mut_obj(d);
        int ok=message && yyjson_mut_obj_add_str(d,message,"role","tool")
            && yyjson_mut_obj_add_val(d,message,"tool_call_id",yyjson_val_mut_copy(d,id))
            && yyjson_mut_obj_add_strcpy(d,message,"content",text)
            && yyjson_mut_arr_add_val(messages,message);
        free(text);
        if(!ok)return 0;
    }
    if(yyjson_mut_arr_size(user_parts)) {
        yyjson_mut_val *user=yyjson_mut_obj(d);
        if(!user || !yyjson_mut_obj_add_str(d,user,"role","user")
            || !yyjson_mut_obj_add_val(d,user,"content",user_parts)
            || !yyjson_mut_arr_add_val(messages,user))return 0;
    }
    return 2;
}
/* Map thinking intent to Chat's coarser reasoning_effort hint. The exact
 * Anthropic budget cannot be preserved. *visible reports whether the client
 * asked to receive the reasoning text itself. */
static int thinking_valid(yyjson_val *thinking,const char **effort,int *visible) {
    *effort=NULL;*visible=0;
    if(!thinking)return 1;
    const char *const fields[]={"type","budget_tokens","display",NULL};
    yyjson_val *type=yyjson_obj_get(thinking,"type"),*display=yyjson_obj_get(thinking,"display");
    yyjson_val *budget=yyjson_obj_get(thinking,"budget_tokens");
    int omitted=yyjson_equals_str(display,"omitted");
    if(!permitted(thinking,fields)
        || (display && !yyjson_is_null(display) && !omitted && !yyjson_equals_str(display,"summarized")))return 0;
    if(yyjson_equals_str(type,"disabled")) {*effort="none";return budget==NULL;}
    *visible=!omitted;
    if(yyjson_equals_str(type,"adaptive")) {
        if(budget)return 0;
        *effort="medium";return 1;
    }
    if(yyjson_equals_str(type,"enabled") && yyjson_is_int(budget)
        && yyjson_get_sint(budget)>0) {
        *effort="high";return 1;
    }
    return 0;
}
/* output_config holds an explicit effort and an optional JSON schema. Levels
 * above "high" have no portable Chat equivalent. */
static int output_config_valid(yyjson_val *config,const char **effort,yyjson_val **schema) {
    *schema=NULL;
    if(!config || yyjson_is_null(config))return 1;
    const char *const fields[]={"effort","format",NULL},*const format_fields[]={"type","schema",NULL};
    const char *const levels[]={"low","medium","high","xhigh","max",NULL};
    yyjson_val *level=yyjson_obj_get(config,"effort"),*format=yyjson_obj_get(config,"format");
    if(!permitted(config,fields))return 0;
    if(level && !yyjson_is_null(level)) {
        int found=-1;
        for(int i=0;levels[i];i++)if(yyjson_equals_str(level,levels[i]))found=i;
        if(found<0)return 0;
        if(!*effort || strcmp(*effort,"none"))*effort=levels[found>2?2:found];
    }
    if(format && !yyjson_is_null(format)) {
        *schema=yyjson_obj_get(format,"schema");
        if(!permitted(format,format_fields) || !yyjson_equals_str(yyjson_obj_get(format,"type"),"json_schema")
            || !yyjson_is_obj(*schema))return 0;
    }
    return 1;
}
/* Reasoning blocks are never replayed to the Chat backend, so a
 * clear_thinking-only request is already satisfied without editing content.
 * Tool-result clearing would change history and must remain unsupported. */
static int context_valid(yyjson_val *context) {
    if(!context)return 1;
    const char *const fields[]={"edits",NULL},*const edit_fields[]={"type","keep",NULL};
    yyjson_val *edits=yyjson_obj_get(context,"edits");
    if(!permitted(context,fields) || !yyjson_is_arr(edits) || yyjson_arr_size(edits)>4)return 0;
    size_t i,n;yyjson_val *edit;
    yyjson_arr_foreach(edits,i,n,edit) {
        yyjson_val *keep=yyjson_obj_get(edit,"keep");
        if(!permitted(edit,edit_fields)
            || !yyjson_equals_str(yyjson_obj_get(edit,"type"),"clear_thinking_20251015"))
            return 0;
        if(keep && !yyjson_equals_str(keep,"all")) {
            const char *const keep_fields[]={"type","value",NULL};
            yyjson_val *value=yyjson_obj_get(keep,"value");
            if(!permitted(keep,keep_fields)
                || !yyjson_equals_str(yyjson_obj_get(keep,"type"),"thinking_turns")
                || !yyjson_is_int(value) || yyjson_get_sint(value)<=0)return 0;
        }
    }
    return 1;
}
static yyjson_mut_doc *convert_request(yyjson_val *root,int *visible_thinking) {
    const char *const allowed[]={"model","messages","max_tokens","system",
        "stream","temperature","top_p","stop_sequences","tools","tool_choice","metadata",
        "thinking","context_management","output_config",NULL};
    yyjson_val *model=yyjson_obj_get(root,"model"),*items=yyjson_obj_get(root,"messages");
    yyjson_val *max=yyjson_obj_get(root,"max_tokens"),*sys=yyjson_obj_get(root,"system");
    yyjson_val *stream=yyjson_obj_get(root,"stream"),*temp=yyjson_obj_get(root,"temperature");
    yyjson_val *top=yyjson_obj_get(root,"top_p"),*stops=yyjson_obj_get(root,"stop_sequences");
    yyjson_val *thinking=yyjson_obj_get(root,"thinking");
    yyjson_val *context=yyjson_obj_get(root,"context_management");
    const char *reasoning_effort=NULL;
    yyjson_val *schema=NULL;
    if(!thinking_valid(thinking,&reasoning_effort,visible_thinking) || !context_valid(context)
        || !output_config_valid(yyjson_obj_get(root,"output_config"),&reasoning_effort,&schema))return NULL;
    yyjson_val *metadata=yyjson_obj_get(root,"metadata");
    const char *const meta_fields[]={"user_id",NULL};
    yyjson_val *user_id=yyjson_obj_get(metadata,"user_id");
    if(metadata && (!permitted(metadata,meta_fields)
        || (user_id && (!string_value(user_id) || yyjson_get_len(user_id)>256))))return NULL;
    /* Metadata is client annotation only: do not forward/store user IDs. */
    if(!permitted(root,allowed) || !string_value(model) || !yyjson_get_len(model)
        || !yyjson_is_arr(items) || !yyjson_arr_size(items)
        || !yyjson_is_int(max) || yyjson_get_sint(max)<=0
        || (sys && !string_value(sys) && !yyjson_is_arr(sys))
        || (stream && !yyjson_is_bool(stream))
        || (temp && !yyjson_is_num(temp)) || (top && !yyjson_is_num(top))
        || (stops && !yyjson_is_arr(stops)))return NULL;
    yyjson_mut_doc *doc=yyjson_mut_doc_new(NULL);
    if(!doc)return NULL;
    yyjson_mut_val *chat=yyjson_mut_obj(doc),*messages=yyjson_mut_arr(doc);
    if(!chat || !messages)goto fail;
    yyjson_mut_doc_set_root(doc,chat);
    if(!yyjson_mut_obj_add_val(doc,chat,"model",yyjson_val_mut_copy(doc,model))
        || !yyjson_mut_obj_add_val(doc,chat,"max_tokens",yyjson_val_mut_copy(doc,max))
        || !yyjson_mut_obj_add_bool(doc,chat,"stream",stream && yyjson_get_bool(stream)))goto fail;
    if(yyjson_is_true(stream) && !yyjson_mut_obj_add_bool(doc,
        yyjson_mut_obj_add_obj(doc,chat,"stream_options"),"include_usage",1))goto fail;
    if(reasoning_effort && !yyjson_mut_obj_add_str(doc,chat,"reasoning_effort",reasoning_effort))goto fail;
    if(schema) {
        yyjson_mut_val *format=yyjson_mut_obj_add_obj(doc,chat,"response_format");
        yyjson_mut_val *spec=yyjson_mut_obj(doc);
        if(!format || !spec || !yyjson_mut_obj_add_str(doc,format,"type","json_schema")
            || !yyjson_mut_obj_add_str(doc,spec,"name","output")
            || !yyjson_mut_obj_add_val(doc,spec,"schema",yyjson_val_mut_copy(doc,schema))
            || !yyjson_mut_obj_add_val(doc,format,"json_schema",spec))goto fail;
    }
    if(sys) {
        char *value=system_text(sys);
        if(!value)goto fail;
        yyjson_mut_val *system=yyjson_mut_obj(doc);
        int ok=system && yyjson_mut_obj_add_str(doc,system,"role","system")
            && yyjson_mut_obj_add_strcpy(doc,system,"content",value)
            && yyjson_mut_arr_add_val(messages,system);
        free(value);
        if(!ok)goto fail;
    }
    const char *const msg_keys[]={"role","content",NULL};
    size_t i,n;yyjson_val *msg;
    yyjson_arr_foreach(items,i,n,msg) {
        yyjson_val *role=yyjson_obj_get(msg,"role"),*content=yyjson_obj_get(msg,"content");
        if(!permitted(msg,msg_keys)
            || (!yyjson_equals_str(role,"user") && !yyjson_equals_str(role,"assistant")))goto fail;
        if(yyjson_equals_str(role,"user")) {
            int results=add_tool_results(doc,messages,content);
            if(!results)goto fail;
            if(results==2)continue;
        }
        yyjson_mut_val *entry=yyjson_mut_obj(doc);
        if(!entry || !yyjson_mut_obj_add_val(doc,entry,"role",yyjson_val_mut_copy(doc,role))
            || !add_text(doc,entry,content,yyjson_equals_str(role,"assistant")) || !yyjson_mut_arr_add_val(messages,entry))goto fail;
        if(yyjson_equals_str(role,"user") && yyjson_mut_obj_get(entry,"tool_calls"))goto fail;
    }
    if(!yyjson_mut_obj_add_val(doc,chat,"messages",messages))goto fail;
    if(temp && !yyjson_mut_obj_add_val(doc,chat,"temperature",yyjson_val_mut_copy(doc,temp)))goto fail;
    if(top && !yyjson_mut_obj_add_val(doc,chat,"top_p",yyjson_val_mut_copy(doc,top)))goto fail;
    yyjson_val *tools=yyjson_obj_get(root,"tools");
    if(tools) {
        if(!yyjson_is_arr(tools))goto fail;
        yyjson_mut_val *out=yyjson_mut_arr(doc);
        if(!out)goto fail;
        const char *const tool_fields[]={"name","description","input_schema","type","cache_control",
            "eager_input_streaming","defer_loading","strict",NULL};
        size_t ti,tn;yyjson_val *tool;
        yyjson_arr_foreach(tools,ti,tn,tool) {
            yyjson_val *name=yyjson_obj_get(tool,"name");
            yyjson_val *desc=yyjson_obj_get(tool,"description");
            yyjson_val *schema=yyjson_obj_get(tool,"input_schema");
            yyjson_val *type=yyjson_obj_get(tool,"type"),*strict=yyjson_obj_get(tool,"strict");
            /* Deferred tools need server-side tool search. Refusing them makes
             * Claude Code send the complete tool list instead. */
            if((type && !yyjson_equals_str(type,"custom")) || (strict && !yyjson_is_bool(strict))
                || !cache_hint(yyjson_obj_get(tool,"cache_control"))
                || yyjson_is_true(yyjson_obj_get(tool,"defer_loading")))goto fail;
            if(!permitted(tool,tool_fields) || !string_value(name) || !yyjson_get_len(name)
                || !yyjson_is_obj(schema) || (desc && !string_value(desc)))goto fail;
            yyjson_mut_val *converted=yyjson_mut_obj(doc),*function=yyjson_mut_obj(doc);
            if(!converted || !function
                || !yyjson_mut_obj_add_str(doc,converted,"type","function")
                || !yyjson_mut_obj_add_val(doc,function,"name",yyjson_val_mut_copy(doc,name))
                || !yyjson_mut_obj_add_val(doc,function,"parameters",yyjson_val_mut_copy(doc,schema))
                || (desc && !yyjson_mut_obj_add_val(doc,function,"description",yyjson_val_mut_copy(doc,desc)))
                || (strict && !yyjson_mut_obj_add_val(doc,function,"strict",yyjson_val_mut_copy(doc,strict)))
                || !yyjson_mut_obj_add_val(doc,converted,"function",function)
                || !yyjson_mut_arr_add_val(out,converted))goto fail;
        }
        if(yyjson_arr_size(tools) && !yyjson_mut_obj_add_val(doc,chat,"tools",out))goto fail;
    }
    yyjson_val *choice=yyjson_obj_get(root,"tool_choice");
    if(choice) {
        const char *const choice_fields[]={"type","name","disable_parallel_tool_use",NULL};
        yyjson_val *kind=yyjson_obj_get(choice,"type"),*name=yyjson_obj_get(choice,"name");
        yyjson_val *disable=yyjson_obj_get(choice,"disable_parallel_tool_use");
        if(!permitted(choice,choice_fields)
            || (disable && !yyjson_is_bool(disable))
            || (yyjson_equals_str(kind,"tool")
                ? (!string_value(name) || !yyjson_get_len(name))
                : name!=NULL)
            || (!yyjson_equals_str(kind,"auto") && !yyjson_equals_str(kind,"none")
                && !yyjson_equals_str(kind,"any") && !yyjson_equals_str(kind,"tool"))
            || (!yyjson_arr_size(tools) && !yyjson_equals_str(kind,"none")))goto fail;
        if(disable && !yyjson_mut_obj_add_bool(doc,chat,"parallel_tool_calls",!yyjson_get_bool(disable)))goto fail;
        if(yyjson_equals_str(kind,"tool")) {
            yyjson_mut_val *selector=yyjson_mut_obj(doc),*fn=yyjson_mut_obj(doc);
            if(!selector || !fn || !yyjson_mut_obj_add_str(doc,selector,"type","function")
                || !yyjson_mut_obj_add_val(doc,fn,"name",yyjson_val_mut_copy(doc,name))
                || !yyjson_mut_obj_add_val(doc,selector,"function",fn)
                || !yyjson_mut_obj_add_val(doc,chat,"tool_choice",selector))goto fail;
        } else {
            const char *mapped=yyjson_equals_str(kind,"any")?"required":
                yyjson_equals_str(kind,"none")?"none":"auto";
            if(!yyjson_mut_obj_add_str(doc,chat,"tool_choice",mapped))goto fail;
        }
    }
    if(stops) {
        size_t j,count; yyjson_val *stop;
        yyjson_arr_foreach(stops,j,count,stop)if(!string_value(stop))goto fail;
        if(yyjson_arr_size(stops) && !yyjson_mut_obj_add_val(doc,chat,"stop",yyjson_val_mut_copy(doc,stops)))goto fail;
    }
    return doc;
fail:
    yyjson_mut_doc_free(doc);return NULL;
}
static size_t collect_bytes(void *ctx,long status,const char *mime,const char *bytes,size_t count) {
    (void)status;(void)mime;
    response_buffer *buffer=ctx;
    if(count>MAX_RESPONSE_BYTES || buffer->size>MAX_RESPONSE_BYTES-count)return 0;
    char *allocated=realloc(buffer->bytes,buffer->size+count+1);
    if(!allocated)return 0;
    buffer->bytes=allocated;
    memcpy(buffer->bytes+buffer->size,bytes,count);
    buffer->size+=count;
    buffer->bytes[buffer->size]=0;
    return count;
}
yyjson_mut_val *anthropic_usage(yyjson_mut_doc *doc,yyjson_mut_val *parent,const chat_usage *usage) {
    yyjson_mut_val *out=yyjson_mut_obj_add_obj(doc,parent,"usage");
    /* Anthropic counts cached input separately; Chat includes it in the prompt. */
    yyjson_mut_obj_add_sint(doc,out,"input_tokens",usage->input-usage->cached);
    if(usage->has_cached)yyjson_mut_obj_add_sint(doc,out,"cache_read_input_tokens",usage->cached);
    yyjson_mut_obj_add_sint(doc,out,"output_tokens",usage->output);
    return out;
}
static void convert_response(int fd,yyjson_val *root,yyjson_val *model,int visible_thinking) {
    yyjson_val *choices=yyjson_obj_get(root,"choices");
    yyjson_val *choice=yyjson_arr_get(choices,0),*message=yyjson_obj_get(choice,"message");
    yyjson_val *content=yyjson_obj_get(message,"content"),*finish=yyjson_obj_get(choice,"finish_reason");
    yyjson_val *calls=yyjson_obj_get(message,"tool_calls");
    int has_calls=yyjson_is_arr(calls) && yyjson_arr_size(calls)>0;
    int has_text=string_value(content);
    int length=yyjson_equals_str(finish,"length"),filtered=yyjson_equals_str(finish,"content_filter");
    const char *thought=visible_thinking?chat_reasoning(message):NULL;
    chat_usage usage={0};
    if(!yyjson_is_arr(choices) || yyjson_arr_size(choices)!=1
        || !yyjson_equals_str(yyjson_obj_get(message,"role"),"assistant")
        || (!has_text && !(has_calls && (!content || yyjson_is_null(content))))
        || (calls && !yyjson_is_null(calls) && !yyjson_is_arr(calls))
        || (!yyjson_equals_str(finish,"stop") && !length && !filtered
            && !(has_calls && yyjson_equals_str(finish,"tool_calls")))
        || !chat_usage_read(yyjson_obj_get(root,"usage"),&usage) || !usage.known) {
        bad_upstream(fd);return;
    }
    unsigned char entropy[16];
    FILE *random=fopen("/dev/urandom","rb");
    if(!random){bad_upstream(fd);return;}
    int ok=fread(entropy,1,sizeof entropy,random)==sizeof entropy;
    fclose(random);
    if(!ok){bad_upstream(fd);return;}
    char id[37]="msg_";
    for(size_t i=0;i<16;i++)snprintf(id+4+2*i,3,"%02x",entropy[i]);
    yyjson_mut_doc *doc=yyjson_mut_doc_new(NULL);
    if(!doc){bad_upstream(fd);return;}
    yyjson_mut_val *result=yyjson_mut_obj(doc);
    yyjson_mut_obj_add_str(doc,result,"type","message");
    yyjson_mut_obj_add_strcpy(doc,result,"id",id);
    yyjson_mut_obj_add_str(doc,result,"role","assistant");
    yyjson_mut_obj_add_val(doc,result,"model",yyjson_val_mut_copy(doc,model));
    yyjson_mut_val *blocks=yyjson_mut_obj_add_arr(doc,result,"content");
    if(thought) {
        yyjson_mut_val *block=yyjson_mut_obj(doc);
        /* A signature proves Anthropic produced the block. It stays empty. */
        if(!block || !yyjson_mut_obj_add_str(doc,block,"type","thinking")
            || !yyjson_mut_obj_add_str(doc,block,"thinking",thought)
            || !yyjson_mut_obj_add_str(doc,block,"signature","")
            || !yyjson_mut_arr_add_val(blocks,block)) {
            yyjson_mut_doc_free(doc);bad_upstream(fd);return;
        }
    }
    if(has_text && yyjson_get_len(content)) {
        yyjson_mut_val *block=yyjson_mut_obj(doc);
        if(!block || !yyjson_mut_obj_add_str(doc,block,"type","text")
            || !yyjson_mut_obj_add_val(doc,block,"text",yyjson_val_mut_copy(doc,content))
            || !yyjson_mut_arr_add_val(blocks,block)) {
            yyjson_mut_doc_free(doc);bad_upstream(fd);return;
        }
    }
    if(has_calls) {
        size_t i,n;yyjson_val *call;
        yyjson_arr_foreach(calls,i,n,call) {
            yyjson_val *id=yyjson_obj_get(call,"id"),*fn=yyjson_obj_get(call,"function");
            yyjson_val *name=yyjson_obj_get(fn,"name"),*arguments=yyjson_obj_get(fn,"arguments");
            if(!yyjson_equals_str(yyjson_obj_get(call,"type"),"function")
                || !string_value(id) || !yyjson_get_len(id)
                || !string_value(name) || !yyjson_get_len(name)
                || !string_value(arguments)) {
                yyjson_mut_doc_free(doc);bad_upstream(fd);return;
            }
            /* Calls without parameters may carry no arguments at all. */
            const char *raw=yyjson_get_len(arguments)?yyjson_get_str(arguments):"{}";
            yyjson_doc *parsed=yyjson_read(raw,strlen(raw),0);
            yyjson_val *input=parsed?yyjson_doc_get_root(parsed):NULL;
            if(!yyjson_is_obj(input)) {
                yyjson_doc_free(parsed);
                if(length)continue; /* Cut off by the token limit. */
                yyjson_mut_doc_free(doc);bad_upstream(fd);return;
            }
            yyjson_mut_val *block=yyjson_mut_obj(doc);
            int valid=block && yyjson_mut_obj_add_str(doc,block,"type","tool_use")
                && yyjson_mut_obj_add_val(doc,block,"id",yyjson_val_mut_copy(doc,id))
                && yyjson_mut_obj_add_val(doc,block,"name",yyjson_val_mut_copy(doc,name))
                && yyjson_mut_obj_add_val(doc,block,"input",yyjson_val_mut_copy(doc,input))
                && yyjson_mut_arr_add_val(blocks,block);
            yyjson_doc_free(parsed);
            if(!valid){yyjson_mut_doc_free(doc);bad_upstream(fd);return;}
        }
    }
    yyjson_mut_obj_add_str(doc,result,"stop_reason",length?"max_tokens":filtered?"refusal":
        has_calls?"tool_use":"end_turn");
    yyjson_mut_obj_add_null(doc,result,"stop_sequence");
    anthropic_usage(doc,result,&usage);
    yyjson_mut_doc_set_root(doc,result);
    char *json=yyjson_mut_write(doc,0,NULL);
    if(json)reply(fd,200,"application/json",json);
    else bad_upstream(fd);
    free(json);yyjson_mut_doc_free(doc);
}
/* Optional local-only rejection diagnostics. Print static protocol field names,
 * never user-supplied values, arbitrary field names or prompt/tool text. */
static void diagnostic_shape(yyjson_val *root) {
    const char *trace=getenv("YAG_TRACE_ANTHROPIC_SHAPE");
    if(!trace || strcmp(trace,"1"))return;
    if(!yyjson_is_obj(root)){fprintf(stderr,"YAG Anthropic shape: invalid_root\n");return;}
    const char *const named[]={"model","messages","max_tokens","system","stream",
        "temperature","top_p","top_k","stop_sequences","tools","tool_choice",
        "metadata","thinking","output_config","context_management","service_tier",
        "speed","betas",NULL};
    fprintf(stderr,"YAG Anthropic shape: top=");
    yyjson_obj_iter it=yyjson_obj_iter_with(root);yyjson_val *key;
    while((key=yyjson_obj_iter_next(&it))) {
        const char *name="other";
        for(int i=0;named[i];i++)if(yyjson_equals_str(key,named[i])){name=named[i];break;}
        fprintf(stderr,"%s,",name);
    }
    yyjson_val *messages=yyjson_obj_get(root,"messages");
    fprintf(stderr," messages=%zu",yyjson_arr_size(messages));
    size_t i,n;yyjson_val *message;
    yyjson_arr_foreach(messages,i,n,message) {
        yyjson_val *content=yyjson_obj_get(message,"content");
        if(i>=3)break;
        fprintf(stderr," m%zu=",i);
        if(yyjson_is_str(content))fprintf(stderr,"string");
        else if(yyjson_is_arr(content)) {
            size_t j,c;yyjson_val *block;
            yyjson_arr_foreach(content,j,c,block) {
                const char *type="other";
                const char *const known[]={"text","tool_result","tool_use","image",
                    "document","thinking","redacted_thinking","server_tool_use",NULL};
                yyjson_val *value=yyjson_obj_get(block,"type");
                for(int k=0;known[k];k++)if(yyjson_equals_str(value,known[k])){type=known[k];break;}
                fprintf(stderr,"%s,",type);
                if(j>=5)break;
            }
        } else fprintf(stderr,"other");
    }
    yyjson_val *thinking=yyjson_obj_get(root,"thinking");
    yyjson_val *kind=yyjson_obj_get(thinking,"type");
    const char *thinking_type=yyjson_equals_str(kind,"enabled")?"enabled":
        yyjson_equals_str(kind,"disabled")?"disabled":
        yyjson_equals_str(kind,"adaptive")?"adaptive":"other";
    yyjson_val *context=yyjson_obj_get(root,"context_management");
    yyjson_val *edits=yyjson_obj_get(context,"edits");
    fprintf(stderr," tools=%zu thinking=%s context_edits=%zu",
        yyjson_arr_size(yyjson_obj_get(root,"tools")),thinking_type,yyjson_arr_size(edits));
    const char *const type_names[]={"clear_tool_uses_20250919","clear_thinking_20251015",NULL};
    yyjson_val *edit=yyjson_arr_get(edits,0),*etype=yyjson_obj_get(edit,"type");
    for(int i=0;type_names[i];i++)if(yyjson_equals_str(etype,type_names[i]))
        fprintf(stderr," edit_type=%s",type_names[i]);
    yyjson_val *tools=yyjson_obj_get(root,"tools");
    yyjson_val *first=yyjson_arr_get(tools,0);
    const char *const known[]={"name","description","input_schema","cache_control",
        "type","strict","defer_loading","eager_input_streaming","input_examples",NULL};
    fprintf(stderr," tool_fields=");
    if(yyjson_is_obj(first)) {
        yyjson_obj_iter ti=yyjson_obj_iter_with(first);yyjson_val *tk;
        while((tk=yyjson_obj_iter_next(&ti))) {
            const char *label="other";
            for(int i=0;known[i];i++)if(yyjson_equals_str(tk,known[i]))
                {label=known[i];break;}
            fprintf(stderr,"%s,",label);
        }
    }
    fprintf(stderr,"\n");
}
/* Name the rejected top-level field when it is a known protocol field. Other
 * names come from the client and are never echoed. */
static void unsupported_request(int fd,yyjson_val *root) {
    const char *const named[]={"top_k","service_tier","container","mcp_servers","speed","betas",
        "inference_geo","cache_control",NULL};
    char message[256]="Unsupported Messages input: request contains fields or content not supported by this gateway";
    for(int i=0;named[i];i++)if(yyjson_obj_get(root,named[i])) {
        size_t used=strlen(message);
        snprintf(message+used,sizeof message-used," (%s)",named[i]);break;
    }
    diagnostic_shape(root);
    anthropic_error(fd,400,message);
}
void anthropic_messages_handle(int fd,const yag_config *cfg,const char *body,size_t size) {
    yyjson_doc *request=yyjson_read(body,size,0);
    yyjson_val *root=request?yyjson_doc_get_root(request):NULL;
    int visible_thinking=0;
    yyjson_mut_doc *translated=convert_request(root,&visible_thinking);
    if(!translated){unsupported_request(fd,root);yyjson_doc_free(request);return;}
    char *json=yyjson_mut_write(translated,0,NULL);
    yyjson_mut_doc_free(translated);
    if(!json){bad_upstream(fd);yyjson_doc_free(request);return;}
    const char *model=yyjson_get_str(yyjson_obj_get(root,"model"));
    if(yyjson_is_true(yyjson_obj_get(root,"stream"))) {
        anthropic_stream_handle(fd,cfg,model,json,visible_thinking);
        free(json);yyjson_doc_free(request);return;
    }
    response_buffer data={0};
    chat_outcome outcome;
    chat_exchange(cfg,model,json,collect_bytes,&data,fd,&outcome);
    if(outcome.rc!=CURLE_OK || outcome.status<200 || outcome.status>=300)anthropic_upstream_error(fd,&outcome);
    else {
        yyjson_doc *backend=yyjson_read(data.bytes,data.size,0);
        convert_response(fd,backend?yyjson_doc_get_root(backend):NULL,yyjson_obj_get(root,"model"),visible_thinking);
        yyjson_doc_free(backend);
    }
    chat_outcome_free(&outcome);
    free(json);free(data.bytes);yyjson_doc_free(request);
}
