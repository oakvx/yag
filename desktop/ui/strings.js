'use strict'

// The page is written in English. Other languages are here, keyed by the English
// text, so a sentence without a translation still shows. Nothing is downloaded.
;(function () {
  const it = {
    // Connect
    'Connect to your YAG': 'Collegati al tuo YAG',
    'This app talks only to the computer you choose here.': 'Questa app parla solo con il computer che scegli qui.',
    'Address': 'Indirizzo',
    'This computer': 'Questo computer',
    'Find on my network': 'Cerca nella mia rete',
    'Key': 'Chiave',
    'Connect': 'Collegati',
    'Connecting…': 'Mi collego…',
    'Where do I find them?': 'Dove li trovo?',
    'The computer that runs YAG has both. If YAG runs on this computer, the address is': 'Sono sul computer dove gira YAG. Se è questo computer, l’indirizzo è',
    '. Its key is the value of': '. La chiave è il valore di',
    ', in': ', nel file',
    'after a normal installation.': 'dopo un’installazione normale.',
    'If YAG runs on another computer, ask whoever manages it for an address that starts with': 'Se YAG gira su un altro computer, chiedi a chi lo gestisce un indirizzo che inizia con',
    ', a key of your own, and its certificate. Install the certificate on this computer first: YAG never skips that check.': ', una chiave tutta tua e il suo certificato. Installa prima il certificato su questo computer: YAG non salta mai quel controllo.',
    'No account and no analytics.': 'Nessun account e nessuna statistica.',
    'The key is forgotten when you close the app.': 'La chiave viene dimenticata quando chiudi l’app.',
    'Chats are saved only if you ask.': 'Le chat si salvano solo se lo chiedi.',
    'You can see every address the app has contacted.': 'Puoi vedere ogni indirizzo che l’app ha contattato.',
    'Enter the key.': 'Scrivi la chiave.',
    'Enter the address of your YAG.': 'Scrivi l’indirizzo del tuo YAG.',
    'Looking for YAG on your network…': 'Cerco YAG nella tua rete…',
    'None found. YAG shows up here only if its owner announces it. You can type the address instead.': 'Non ne ho trovati. YAG compare qui solo se chi lo gestisce lo annuncia. Puoi scrivere l’indirizzo a mano.',

    // Problems
    'YAG does not know this key. Copy the whole value, without spaces.': 'YAG non conosce questa chiave. Copiala tutta, senza spazi.',
    'This key is not allowed to do that. Ask for one that can chat and list models.': 'Questa chiave non ha il permesso. Chiedine una che possa chattare e vedere i modelli.',
    'This key is too short. Copy the whole value.': 'Questa chiave è troppo corta. Copiala tutta.',
    'Write only the address, like https://192.168.1.50.': 'Scrivi solo l’indirizzo, per esempio https://192.168.1.50.',
    'Another computer needs an address that starts with https://.': 'Per un altro computer serve un indirizzo che inizia con https://.',
    'This chat is too long to send again. Remove a file or start a new chat.': 'Questa chat è troppo lunga da inviare di nuovo. Togli un file o inizia una nuova chat.',
    'YAG is busy or this key reached its limit. Try again in a moment.': 'YAG è occupato, oppure questa chiave ha raggiunto il limite. Riprova tra poco.',
    '{0} may not be able to see pictures. Try another model.': '{0} forse non sa guardare le immagini. Prova un altro modello.',
    'YAG answers, but the model server behind it does not.': 'YAG risponde, ma il programma con i modelli no.',
    'The model server reported an error. Try again or choose another model.': 'Il programma con i modelli ha dato un errore. Riprova o scegli un altro modello.',
    'The answer was interrupted. Try again.': 'La risposta si è interrotta. Riprova.',
    'No answer from YAG on this computer. Check that it is running.': 'YAG non risponde su questo computer. Controlla che sia acceso.',
    'No answer from {0}. Check that YAG is running there and that this computer trusts its certificate.': '{0} non risponde. Controlla che YAG sia acceso e che questo computer si fidi del suo certificato.',
    'This computer cannot look for YAG on the network. Type the address instead.': 'Questo computer non riesce a cercare YAG nella rete. Scrivi l’indirizzo a mano.',
    'The model used its whole answer to think. Raise the longest answer in Preferences.': 'Il modello ha usato tutta la risposta per ragionare. Alza la lunghezza massima nelle Preferenze.',
    'The model sent an empty answer. Try again.': 'Il modello ha mandato una risposta vuota. Riprova.',

    // Sidebar
    'Chats': 'Chat',
    'New chat': 'Nuova chat',
    'New chat (Ctrl+N)': 'Nuova chat (Ctrl+N)',
    'Search chats': 'Cerca nelle chat',
    'Preferences': 'Preferenze',
    'Today': 'Oggi',
    'Yesterday': 'Ieri',
    'This week': 'Questa settimana',
    'Earlier': 'Più vecchie',
    'Rename': 'Rinomina',
    'Rename {0}': 'Rinomina {0}',
    'Delete': 'Elimina',
    'Delete {0}': 'Elimina {0}',
    'No chat contains this.': 'Nessuna chat lo contiene.',
    'Your chats appear here.': 'Le tue chat compaiono qui.',
    'Chats are saved on this computer.': 'Le chat sono salvate su questo computer.',
    'Chats disappear when you close the app.': 'Le chat spariscono quando chiudi l’app.',
    'Stop saving': 'Non salvarle più',
    'Save them here': 'Salvale qui',

    // Where messages go
    'Where your messages go': 'Dove vanno i tuoi messaggi',
    'You': 'Tu',
    'this computer': 'questo computer',
    'Choose a model (Ctrl+K)': 'Scegli un modello (Ctrl+K)',
    'Copy this chat': 'Copia questa chat',
    'Connected to {0}': 'Collegato a {0}',
    '{0}. The key is only in memory.': '{0}. La chiave è solo in memoria.',
    'Disconnect': 'Scollegati',
    'Find a model': 'Cerca un modello',
    'Reload the list': 'Ricarica l’elenco',
    'No model': 'Nessun modello',
    'No model has this name.': 'Nessun modello ha questo nome.',
    'Pin to the top': 'Tieni in cima',
    'Pin {0}': 'Tieni {0} in cima',
    'Unpin': 'Non tenere in cima',
    'Unpin {0}': 'Non tenere {0} in cima',
    'You can pin up to 20 models.': 'Puoi tenere in cima fino a 20 modelli.',
    'Stays on {0}': 'Resta su {0}',
    'Leaves your network': 'Esce dalla tua rete',
    'May leave your network': 'Potrebbe uscire dalla tua rete',
    'What you write stays on {0}': 'Quello che scrivi resta su {0}',
    'What you write goes over the internet to {0}': 'Quello che scrivi va su internet, a {0}',
    'What you write may leave your network.': 'Quello che scrivi potrebbe uscire dalla tua rete.',
    'This YAG has no models yet.': 'Questo YAG non ha ancora modelli.',
    'Add one in the YAG Console on {0}, then look again.': 'Aggiungine uno nella Console di YAG su {0}, poi controlla di nuovo.',
    'Look again': 'Controlla di nuovo',
    'This is a new chat, so the earlier messages stay where they were.': 'Questa è una nuova chat, così i messaggi di prima restano dov’erano.',
    '{0} is no longer on this YAG. Your next message goes to {1}.': '{0} non è più su questo YAG. Il prossimo messaggio va a {1}.',
    'the model you choose': 'il modello che scegli',

    // Writing
    'Ideas to start': 'Idee per iniziare',
    'Summarise a text': 'Riassumi un testo',
    'Summarise this text in a few points:\n\n': 'Riassumi questo testo in pochi punti:\n\n',
    'Write an email': 'Scrivi un’email',
    'Write a short and polite email to say that ': 'Scrivi un’email breve e gentile per dire che ',
    'Translate': 'Traduci',
    'Translate into English:\n\n': 'Traduci in inglese:\n\n',
    'Explain some code': 'Spiega del codice',
    'Explain what this code does, step by step:\n\n': 'Spiega passo per passo cosa fa questo codice:\n\n',
    'Message': 'Messaggio',
    'Write to {0}': 'Scrivi a {0}',
    'Send': 'Invia',
    'Send (Enter)': 'Invia (Invio)',
    'Stop': 'Ferma',
    'Stop the answer': 'Ferma la risposta',
    'Attached files': 'File allegati',
    'Attach text files or pictures': 'Allega file di testo o immagini',
    'Remove {0}': 'Togli {0}',
    'You can attach up to 10 files.': 'Puoi allegare fino a 10 file.',
    '{0} is not a picture this app can read.': '{0} non è un’immagine che questa app sa leggere.',
    '{0} is larger than 256 KiB.': '{0} supera i 256 KiB.',
    '{0} is not a text file or a picture.': '{0} non è un file di testo né un’immagine.',
    'You are changing an earlier message. What follows it will be replaced.': 'Stai modificando un messaggio precedente. Quello che viene dopo sarà sostituito.',
    'This chat is full. Start a new one.': 'Questa chat è piena. Iniziane una nuova.',
    '{0} runs on the internet. Your message will leave your network, and its provider may charge you.': '{0} gira su internet. Il messaggio uscirà dalla tua rete e il fornitore potrebbe farti pagare.',
    '{0} runs on the internet. This whole chat will leave your network, and its provider may charge you.': '{0} gira su internet. Tutta questa chat uscirà dalla tua rete e il fornitore potrebbe farti pagare.',
    'YAG cannot tell where {0} runs. Your message may leave your network, and a provider may charge you.': 'YAG non sa dove gira {0}. Il messaggio potrebbe uscire dalla tua rete e un fornitore potrebbe farti pagare.',
    'YAG cannot tell where {0} runs. This whole chat may leave your network, and a provider may charge you.': 'YAG non sa dove gira {0}. Tutta questa chat potrebbe uscire dalla tua rete e un fornitore potrebbe farti pagare.',

    // Answers
    'Waiting for {0}…': 'Aspetto {0}…',
    'Thinking…': 'Sta ragionando…',
    'How it got there': 'Come ci è arrivato',
    'Try again': 'Riprova',
    'Edit': 'Modifica',
    'Copy': 'Copia',
    'Copied': 'Copiato',
    'Not allowed': 'Non permesso',
    '{0} tokens': '{0} token',
    '{0} per second': '{0} al secondo',

    // Questions
    'Cancel': 'Annulla',
    'Close': 'Chiudi',
    'Rename chat': 'Rinomina la chat',
    'Delete this chat?': 'Eliminare questa chat?',
    '“{0}” will be deleted from this computer.': '“{0}” sarà eliminata da questo computer.',
    'Stop saving chats?': 'Smettere di salvare le chat?',
    'The saved copies are deleted from this computer. Open chats stay until you close the app.': 'Le copie salvate vengono eliminate da questo computer. Le chat aperte restano finché non chiudi l’app.',
    'Stop and delete copies': 'Smetti ed elimina le copie',
    'Delete all chats?': 'Eliminare tutte le chat?',
    'Every chat on this computer is deleted, with every YAG you used.': 'Vengono eliminate tutte le chat di questo computer, con ogni YAG che hai usato.',
    'Delete all': 'Elimina tutte',
    'There is no room to save every chat. Delete some old ones.': 'Non c’è spazio per salvare tutte le chat. Eliminane qualcuna vecchia.',
    'This computer could not save your chats.': 'Questo computer non è riuscito a salvare le chat.',
    'The chats are deleted, but this computer may keep traces of them until it reuses the space.': 'Le chat sono eliminate, ma il computer potrebbe tenerne tracce finché non riusa lo spazio.',

    // Preferences
    'Back': 'Indietro',
    'Privacy': 'Privacy',
    'Save chats on this computer': 'Salva le chat su questo computer',
    'Without encryption and without pictures, up to 40 chats. When this is off, chats disappear when you close the app.': 'Senza cifratura e senza immagini, fino a 40 chat. Se è spento, le chat spariscono quando chiudi l’app.',
    'Delete all chats': 'Elimina tutte le chat',
    'What this app has contacted': 'Che cosa ha contattato questa app',
    'Since you opened it. YAG Desktop has no analytics and no account. Not counted: other apps that use the local address below, and connections your operating system makes to draw this window.': 'Da quando l’hai aperta. YAG Desktop non ha statistiche né account. Non sono contate le altre app che usano l’indirizzo locale qui sotto e le connessioni che il sistema fa per disegnare questa finestra.',
    'For': 'Per',
    'Times': 'Volte',
    'Nothing.': 'Niente.',
    'Your local network': 'La tua rete locale',
    'List of models': 'Elenco dei modelli',
    'Chat': 'Chat',
    'Local address for other apps': 'Indirizzo locale per altre app',
    'Looking for YAG': 'Ricerca di YAG',
    'Looking for updates': 'Ricerca di aggiornamenti',
    'Download of an update': 'Download di un aggiornamento',
    'Answers': 'Risposte',
    'These settings are remembered on this computer.': 'Queste impostazioni restano su questo computer.',
    'Instructions for every chat': 'Istruzioni per ogni chat',
    'Answer in Italian. Be brief.': 'Dammi del tu. Rispondi in breve.',
    'Creativity': 'Creatività',
    'Longest answer, in tokens': 'Lunghezza massima della risposta, in token',
    'Look': 'Aspetto',
    'Language': 'Lingua',
    'System': 'Sistema',
    'Colours': 'Colori',
    'Light': 'Chiari',
    'Dark': 'Scuri',
    'Text in chats': 'Testo delle chat',
    'Small': 'Piccolo',
    'Normal': 'Normale',
    'Large': 'Grande',
    'Other apps': 'Altre app',
    'Use these models in other apps': 'Usa questi modelli in altre app',
    'Opens an OpenAI-compatible address that only programs on this computer can reach. It has its own key and closes with the app.': 'Apre un indirizzo compatibile con OpenAI che solo i programmi di questo computer possono raggiungere. Ha una chiave sua e si chiude con l’app.',
    'Include models that may leave your network': 'Includi i modelli che potrebbero uscire dalla tua rete',
    'Other apps could then send messages to outside providers, which may charge you. YAG asks again every time.': 'Le altre app potrebbero mandare messaggi a fornitori esterni, che potrebbero farti pagare. YAG lo richiede ogni volta.',
    'Include models that may leave your network?': 'Includere i modelli che potrebbero uscire dalla tua rete?',
    'Any program that has the local key can then send messages to outside providers, and you may be charged.': 'Ogni programma che ha la chiave locale potrà mandare messaggi a fornitori esterni, e potresti pagare.',
    'Include them': 'Includili',
    'Open local address': 'Apri l’indirizzo locale',
    'Close local address': 'Chiudi l’indirizzo locale',
    'No model is certain to stay on your network. Turn on the option above to include the others.': 'Nessun modello resta di sicuro nella tua rete. Accendi l’opzione qui sopra per includere gli altri.',
    'Copy address': 'Copia l’indirizzo',
    'Copy key': 'Copia la chiave',
    'Updates': 'Aggiornamenti',
    'Look for updates when the app starts': 'Cerca aggiornamenti all’avvio',
    'Asks GitHub, which sees your IP address. No key, model or chat is sent.': 'Lo chiede a GitHub, che vede il tuo indirizzo IP. Non vengono inviati chiavi, modelli o chat.',
    'Check now': 'Controlla ora',
    'Download': 'Scarica',
    'Copy link to the release page': 'Copia il link alla pagina della versione',
    'Downloads are checked against the published checksums. The installers are not signed yet, so your system shows a warning, and YAG never starts one by itself.': 'I file scaricati vengono confrontati con le impronte pubblicate. Gli installatori non sono ancora firmati, quindi il sistema mostra un avviso, e YAG non ne avvia mai uno da solo.',
    'Asking GitHub…': 'Chiedo a GitHub…',
    'You have the latest version ({0}).': 'Hai l’ultima versione ({0}).',
    '{0} is available.': 'È disponibile {0}.',
    '{0} is available': 'È disponibile {0}',
    '{0} is available, but not for this kind of computer.': 'È disponibile {0}, ma non per questo tipo di computer.',
    'Downloading and checking the file…': 'Scarico e controllo il file…',
    'Saved to {0}. Close YAG, then open it to install.': 'Salvato in {0}. Chiudi YAG, poi aprilo per installare.',
    'Not downloaded: {0}': 'Non scaricato: {0}',
    'This version is already in your Downloads folder.': 'Questa versione è già nella cartella Download.',
    'The file is not the one that was published, so it was not kept.': 'Il file non è quello pubblicato, quindi non l’ho tenuto.',
    'There is no installer for this kind of computer.': 'Non c’è un installatore per questo tipo di computer.',
    'GitHub did not answer as expected. Try again later.': 'GitHub non ha risposto come previsto. Riprova più tardi.',
    'Keyboard': 'Tastiera',
    'Choose a model': 'Scegli un modello',
    'New line in a message': 'Vai a capo in un messaggio',
    'Stop an answer, or close what is open': 'Ferma una risposta, o chiudi quello che è aperto'
  }
  let words = {}

  /** The sentence in the chosen language, with {0}, {1}… replaced by the values. */
  function t(text, ...values) {
    const sentence = Object.hasOwn(words, text) ? words[text] : text
    return values.length ? sentence.replace(/\{(\d)\}/g, (_, at) => values[at]) : sentence
  }

  const ATTRIBUTES = ['title', 'placeholder', 'aria-label']
  let fixed
  /** What index.html says, noted once, before the app writes anything in it. */
  function read() {
    const found = []
    for (const node of document.body.querySelectorAll('*')) {
      for (const name of ATTRIBUTES) if (node.hasAttribute(name)) { const text = node.getAttribute(name); found.push(() => node.setAttribute(name, t(text))) }
      if (node.childElementCount === 0 && node.textContent.trim()) { const text = node.textContent; found.push(() => { node.textContent = t(text) }) }
      else for (const child of node.childNodes) {
        const text = child.nodeType === 3 && child.data.trim()
        if (text) { const [before, after] = child.data.split(text); found.push(() => { child.data = before + t(text) + after }) }
      }
    }
    return found
  }

  function use(choice) {
    const language = choice === 'system' ? (/^it\b/i.test(navigator.language) ? 'it' : 'en') : choice
    fixed ||= read()
    words = language === 'it' ? it : {}
    document.documentElement.lang = language
    for (const write of fixed) write()
  }

  window.YagStrings = Object.freeze({ t, use, languages: Object.freeze({ it }) })
})()
