#ifndef YAG_CHAT_ADAPTER_H
#define YAG_CHAT_ADAPTER_H
#include "yag.h"
#include "yyjson.h"

/* Outcome of one translated Chat Completions exchange. Success bodies go to the
 * caller's callback; error bodies stay here so they can be explained. */
typedef struct {
    int rc;               /* CURLcode or YAG_RESOURCE_BUSY */
    long status;          /* 0 when no HTTP response arrived */
    char *body;           /* bounded upstream error body, or NULL */
    size_t size;
    int structured;       /* body is a JSON object with an "error" object */
    char message[512];    /* upstream error text, or "" */
} chat_outcome;

void chat_exchange(const yag_config *cfg,const char *model,const char *json,
                   yag_upstream_write write,void *ctx,int cancel_fd,chat_outcome *out);
void chat_outcome_free(chat_outcome *out);
/* The backend refused YAG's own credential, which the client cannot fix. */
int chat_credential_rejected(const chat_outcome *out);
/* Copies text without splitting a UTF-8 sequence at the end of the buffer. */
void copy_text(char *dst,size_t size,const char *src);

/* Runtimes name generated reasoning differently: Ollama and OpenRouter use
 * "reasoning", llama.cpp, vLLM and DeepSeek "reasoning_content". */
const char *chat_reasoning(yyjson_val *message);
/* Reads optional OpenAI usage. Returns 0 only when it is present but malformed. */
typedef struct { int known; long long input,output,total,cached; int has_cached; } chat_usage;
int chat_usage_read(yyjson_val *usage,chat_usage *out);
#endif
