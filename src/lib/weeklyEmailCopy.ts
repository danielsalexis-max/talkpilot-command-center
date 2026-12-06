/// Settings › Weekly team email (D-1180). Copy kept here, not in en.ts/es.ts,
/// so this feature merges cleanly with other work on the big dictionaries
/// (same pattern as hipaaCopy.ts). No em dashes; es-419 with tuteo.

import type { Locale } from "@/i18n"

const COPY = {
    en: {
        title: "Weekly team email",
        body: "Every Monday at 8 a.m. you get one email about your team's past week: calls, averages, each person's numbers, the best of the week, what repeats across the team, and the calls we couldn't score.",
        fair: "It names people only for good news. Mistakes show up for the whole team, never for one person.",
        onlyYou: "Only you get it, as the owner. Admins don't, and only you can turn it on or off.",
        toggle: "Send me the weekly email",
        timeZone: "Time zone",
        useMine: (tz: string) => `Use my time zone (${tz})`,
        save: "Save",
        saving: "Saving…",
        saved: "Saved.",
        error: "That didn't save. Try again.",
    },
    es: {
        title: "Correo semanal del equipo",
        body: "Cada lunes a las 8 a. m. te llega un correo con la semana de tu equipo: llamadas, promedios, los números de cada persona, lo mejor de la semana, lo que más se repite en el equipo y las llamadas que no pudimos calificar.",
        fair: "Solo nombra a alguien por buenas noticias. Los errores aparecen para todo el equipo, nunca para una persona.",
        onlyYou: "Solo lo recibes tú, porque la cuenta está a tu nombre. Los admins no lo reciben, y solo tú puedes encenderlo o apagarlo.",
        toggle: "Mandarme el correo semanal",
        timeZone: "Zona horaria",
        useMine: (tz: string) => `Usar mi zona horaria (${tz})`,
        save: "Guardar",
        saving: "Guardando…",
        saved: "Guardado.",
        error: "No se guardó. Intenta de nuevo.",
    },
} as const

export function weeklyEmailCopy(locale: Locale) {
    return locale === "es" ? COPY.es : COPY.en
}
