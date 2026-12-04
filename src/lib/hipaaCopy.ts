/// HIPAA mode and the phone-system card (D-1141). Copy kept here, not in
/// en.ts/es.ts, so this feature merges cleanly with other work on the big
/// dictionaries (same pattern as apiWebhooksCopy.ts and aiSetup.ts).
/// Product names (TalkPilot, Team DNA, Mango Voice) and "HIPAA" are never
/// translated.

import type { Locale } from "@/i18n"

const COPY = {
    en: {
        // ── HIPAA note ──
        noteTitle: "HIPAA mode is on",
        noteBody: "Call transcripts, summaries, Deep Dive and score details for this workspace are kept in TalkPilot's HIPAA storage, not here. They open in your browser only. Team DNA, CRM and Slack connections, the Claude and ChatGPT connector, the API and message templates are off.",
        dnaOff: "Team DNA is off in HIPAA mode, because it reads call transcripts.",
        integrationsOff: "CRM, calendar, email and Slack connections, and the Claude and ChatGPT connector, are off in HIPAA mode.",
        apiOff: "The API and webhooks are off in HIPAA mode.",
        templatesOff: "Message templates are off in HIPAA mode, because the CRM note, follow-up email and Slack recap are off.",

        // ── Vault content on the call page ──
        vaultLoading: "Opening this call from HIPAA storage…",
        vaultNotConfigured: "HIPAA storage isn't set up for this site yet, so this call's details can't open.",
        vaultForbidden: "You don't have access to this call's details.",
        vaultNotFound: "This call's details aren't in HIPAA storage yet. If it just ended, try again in a minute.",
        vaultFailed: "This call's details didn't open. Try again in a minute.",
        retry: "Try again",
        summary: "Summary",
        deepDive: "Deep Dive",
        noSummary: "No summary for this call yet.",
        notScoredYet: "The score details aren't ready yet.",
        stagesDone: "Done",
        stagesMissed: "Missed",
        vaultHidden: "Transcript and summary are hidden in this workspace. Ask an owner to change who can read transcripts in Settings.",
        coachOff: "Coaching notes are off in HIPAA mode, because they are sent by email.",

        // ── Phone system card ──
        phoneTitle: "Phone system",
        phoneSub: "When a call rings on someone's extension, TalkPilot shows a Start button on their computer. It never records on its own.",
        provider: "Phone system",
        providerMango: "Mango Voice",
        notConnected: "Not connected yet.",
        connectedSince: (when: string) => `Connected ${when}`,
        lastEvent: (when: string) => `Last call event ${when}`,
        noEventsYet: "No call events yet",
        targetVault: "Calls go to HIPAA storage.",
        generate: "Create webhook URL",
        regenerate: "Create a new URL",
        regenerateConfirm: "Create a new webhook URL? The old one stops working right away, so you'll need to paste the new one into Mango Voice.",
        generating: "Creating…",
        disconnect: "Disconnect",
        disconnectConfirm: "Disconnect Mango Voice? Calls stop showing on your team's computers.",
        urlTitle: "Copy this URL now",
        urlBody: "This is the only time you'll see it. In Mango Voice, add it as a webhook for call events. Anyone with this URL can send call events to your team, so keep it private.",
        copy: "Copy",
        copied: "Copied",
        done: "Done",
        notReady: "Phone systems aren't available yet. Try again later.",
        vaultMissing: "HIPAA storage isn't set up for this site yet, so the webhook URL can't be created.",
        saveError: "That didn't save. Try again.",

        extTitle: "Extensions",
        extSub: "Match each person to their extension in Mango Voice, so a ringing call reaches the right computer.",
        member: "Person",
        extension: "Extension",
        extPlaceholder: "e.g. 104",
        save: "Save",
        saving: "Saving…",
        saved: "Saved",
        extTaken: (ext: string) => `Extension ${ext} already belongs to someone else.`,
        extBad: "An extension is 1 to 32 characters.",
        noMembers: "No one on the team yet.",
    },
    es: {
        noteTitle: "El modo HIPAA está activado",
        noteBody: "Las transcripciones, los resúmenes, el Deep Dive y los detalles de la puntuación de este espacio se guardan en el almacenamiento HIPAA de TalkPilot, no aquí. Solo se abren en tu navegador. Team DNA, las conexiones con CRM y Slack, el conector de Claude y ChatGPT, la API y las plantillas de mensajes están apagados.",
        dnaOff: "Team DNA está apagado en modo HIPAA, porque lee las transcripciones de las llamadas.",
        integrationsOff: "Las conexiones con CRM, calendario, correo y Slack, y el conector de Claude y ChatGPT, están apagados en modo HIPAA.",
        apiOff: "La API y los webhooks están apagados en modo HIPAA.",
        templatesOff: "Las plantillas de mensajes están apagadas en modo HIPAA, porque la nota del CRM, el correo de seguimiento y el resumen de Slack están apagados.",

        vaultLoading: "Abriendo esta llamada desde el almacenamiento HIPAA…",
        vaultNotConfigured: "El almacenamiento HIPAA todavía no está configurado en este sitio, así que no se pueden abrir los detalles de esta llamada.",
        vaultForbidden: "No tienes acceso a los detalles de esta llamada.",
        vaultNotFound: "Los detalles de esta llamada todavía no están en el almacenamiento HIPAA. Si acaba de terminar, vuelve a intentarlo en un minuto.",
        vaultFailed: "No se pudieron abrir los detalles de esta llamada. Vuelve a intentarlo en un minuto.",
        retry: "Reintentar",
        summary: "Resumen",
        deepDive: "Deep Dive",
        noSummary: "Esta llamada todavía no tiene resumen.",
        notScoredYet: "Los detalles de la puntuación todavía no están listos.",
        stagesDone: "Hecho",
        stagesMissed: "Faltó",
        vaultHidden: "La transcripción y el resumen están ocultos en este espacio. Pide a un dueño que cambie quién puede leer transcripciones en Ajustes.",
        coachOff: "Las notas de coaching están apagadas en modo HIPAA, porque se envían por correo.",

        phoneTitle: "Sistema telefónico",
        phoneSub: "Cuando suena una llamada en la extensión de alguien, TalkPilot le muestra un botón de Empezar en su computadora. Nunca graba por su cuenta.",
        provider: "Sistema telefónico",
        providerMango: "Mango Voice",
        notConnected: "Todavía no está conectado.",
        connectedSince: (when: string) => `Conectado el ${when}`,
        lastEvent: (when: string) => `Último evento de llamada: ${when}`,
        noEventsYet: "Todavía no hay eventos de llamadas",
        targetVault: "Las llamadas van al almacenamiento HIPAA.",
        generate: "Crear URL del webhook",
        regenerate: "Crear una URL nueva",
        regenerateConfirm: "¿Crear una URL nueva para el webhook? La anterior deja de funcionar enseguida, así que tendrás que pegar la nueva en Mango Voice.",
        generating: "Creando…",
        disconnect: "Desconectar",
        disconnectConfirm: "¿Desconectar Mango Voice? Las llamadas dejarán de aparecer en las computadoras de tu equipo.",
        urlTitle: "Copia esta URL ahora",
        urlBody: "Es la única vez que la verás. En Mango Voice, agrégala como webhook para los eventos de llamadas. Cualquiera con esta URL puede enviar eventos de llamadas a tu equipo, así que mantenla en privado.",
        copy: "Copiar",
        copied: "Copiada",
        done: "Listo",
        notReady: "Los sistemas telefónicos todavía no están disponibles. Vuelve a intentarlo más tarde.",
        vaultMissing: "El almacenamiento HIPAA todavía no está configurado en este sitio, así que no se puede crear la URL del webhook.",
        saveError: "No se guardó. Vuelve a intentarlo.",

        extTitle: "Extensiones",
        extSub: "Asigna a cada persona su extensión de Mango Voice, para que la llamada que suena llegue a la computadora correcta.",
        member: "Persona",
        extension: "Extensión",
        extPlaceholder: "p. ej. 104",
        save: "Guardar",
        saving: "Guardando…",
        saved: "Guardado",
        extTaken: (ext: string) => `La extensión ${ext} ya es de otra persona.`,
        extBad: "Una extensión tiene de 1 a 32 caracteres.",
        noMembers: "Todavía no hay nadie en el equipo.",
    },
}

export type HipaaCopy = typeof COPY.en

export function hipaaCopy(locale: Locale): HipaaCopy {
    return COPY[locale]
}
