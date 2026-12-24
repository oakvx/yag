#ifndef YAG_STARTUP_H
#define YAG_STARTUP_H
#include "yag.h"
/* Command-line setup that runs once, before any thread or listener exists. */

/* $YAG_CONFIG, or yag/yag.env below $XDG_CONFIG_HOME or ~/.config. */
int startup_default_config(char *path,size_t size);
/* Loads KEY=value lines. Variables already in the environment win. */
int startup_load_file(const char *path);
/* Points YAG_ASSETS at the Console installed next to the executable. */
void startup_find_console(void);
int startup_console_available(const yag_config *cfg);
/* Creates a private configuration with a random key; never overwrites one. */
int startup_init(const char *path,const char *upstream);
/* Reports whether this configuration can serve requests, without listening. */
int startup_check(const yag_config *cfg);
#endif
