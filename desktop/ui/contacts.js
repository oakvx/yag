'use strict'

// Counts the addresses this app asks the native bridge to contact, so that
// Preferences can show them. In memory only; never stored or sent.
;(function () {
  const GITHUB = 'github.com'
  const PURPOSE = {
    list_models: 'List of models', stream_chat: 'Chat', start_relay: 'Local address for other apps',
    discover_hosts: 'Looking for YAG', check_updates: 'Looking for updates', download_update: 'Download of an update'
  }
  const entries = new Map()

  /** Records one native command; commands that contact nothing are ignored. */
  function record(command, args = {}) {
    if (!Object.hasOwn(PURPOSE, command)) return
    let address = GITHUB
    if (command === 'discover_hosts') address = 'Your local network'
    else if (args.url) { try { address = new URL(args.url).host } catch { return } }
    const purpose = PURPOSE[command], id = address + '\n' + purpose
    const entry = entries.get(id) || { address, purpose, times: 0 }
    entry.times++
    entries.set(id, entry)
  }

  window.YagContacts = Object.freeze({ record, list: () => [...entries.values()].map(entry => ({ ...entry })) })
})()
