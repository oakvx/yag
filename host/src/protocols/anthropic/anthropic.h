#ifndef YAG_ANTHROPIC_H
#define YAG_ANTHROPIC_H
#include "chat_adapter.h"
void anthropic_error(int fd,int status,const char *message);
void anthropic_upstream_error(int fd,const chat_outcome *out);
yyjson_mut_val *anthropic_usage(yyjson_mut_doc *doc,yyjson_mut_val *parent,const chat_usage *usage);
void anthropic_stream_handle(int fd,const yag_config *cfg,const char *model,const char *chat_json,int visible_thinking);
#endif
