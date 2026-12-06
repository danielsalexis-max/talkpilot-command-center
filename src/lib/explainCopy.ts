/// What each setting and score changes, said where the manager makes the
/// choice (D-1171). Kept here, not in en.ts/es.ts, so this work merges cleanly
/// with other changes to the big dictionaries (same pattern as hipaaCopy.ts).
///
/// Every line is checked against the code that does the work:
/// `score-session` (grading) and `OrgContextService` (the live coach). If one
/// of those changes, change the line here in the same change. Plain words,
/// short, no em dashes. es-419 with tuteo. Product names are never translated.

import type { Locale } from "@/i18n"

const COPY = {
    en: {
        about: (what: string) => `About ${what}`,

        // ── Scores (scorecard tiles, Calls, Team, Home) ──
        score: {
            overall: "How good the call was, from 0 to 100. TalkPilot grades it against \"What success looks like\" for the call's playbook, or else for its stage. If neither is set, it judges general call quality: questions, listening, objections and a clear next step. Breaking a playbook guardrail pulls it down.",
            adherence: "How closely the rep followed the playbook's steps, from 0 to 100. Each step counts the same: half for doing it, half for covering its required items. Steps that don't fit the call are left out. A call with no playbook has no adherence score.",
            objections: "How well the rep answered pushback. Each objection the customer raised is graded: excellent 100, adequate 70, off-script 30, missed 0. The score is the average. Your objection library sets what a good answer is. A call with no objections has no objection score.",
            accuracy: "How many of the rep's product claims match your Knowledge documents. Most claims can't be checked yet, so read it as a rough signal.",
            averages: "Averages count only scored calls. Calls that were too short, not scored, or left out by a manager don't count.",
            noAdherence: "No playbook on this call",
            noObjections: "No objections came up",
        },

        // ── Playbook page: how it all fits ──
        how: {
            title: "How this page changes coaching and scores",
            rows: [
                ["Playbook steps", "The coach walks the rep through them live. Calls on a playbook get an adherence score."],
                ["What success looks like", "The goal the overall score is graded against. Set it for each stage or each playbook. A playbook's own text wins."],
                ["Guardrails", "Words a rep must never say, set in a playbook. The rep gets a live alert, and the overall score drops."],
                ["Objections", "The coach gives the rep your answer when the pushback comes up. Calls get an objection score."],
                ["Knowledge", "The coach answers questions from these documents. They don't change scores."],
                ["Phrases and tone", "They shape how the coach words its suggestions. They don't change scores."],
            ] as [string, string][],
            foot: "Changes reach reps on their next call. Calls that end from now on are graded with them. Calls already scored keep their score.",
            scopeLink: "Which calls get a score",
        },

        // ── Playbook editor ──
        editor: {
            steps: "The coach follows these steps in order on the call. After the call, each step counts toward the adherence score.",
            required: "Things the rep must cover in this step. Half of the step's adherence points come from covering them.",
            guardrails: "Words the rep must never say. If the rep says one, they get a live alert and it shows on the scorecard. Warn and Flag count as a normal breach: the overall score usually drops to 69 or less. Escalate counts as critical: usually below 50.",
            stage: "Calls on this playbook use this stage's tone and its \"What success looks like\". The coach also gets this stage's objections.",
        },

        // ── A stage's page ──
        stage: {
            successTip: "TalkPilot grades the overall score of each call at this stage against this text. A call is at this stage when its playbook is in this stage. With no playbook, TalkPilot decides the stage from the transcript.",
            overridden: (names: string) => `These playbooks have their own goal, so their calls use it instead: ${names}.`,
            toneTip: "Only the live coach uses the tone, on calls whose playbook is in this stage. It doesn't change any score.",
            objectionsTip: "Objections tied to this stage reach the coach only on calls at this stage. Objections for every stage reach every call. Grading always uses your whole library.",
            alertNoSuccess: (names: string) => `No "What success looks like" yet: ${names}. Calls there are graded on general call quality.`,
        },

        // ── Objections ──
        objections: {
            graded: "After the call, every objection the customer raised is graded against these answers, even ones not in your library. That makes the objection score.",
            severityTip: "Critical objections come first in what the coach and the grader read, and they are marked as critical. Use it for pushback that loses deals.",
        },

        // ── Settings › Scoring ──
        scoring: {
            whichTip: "After each call, TalkPilot reads the transcript and decides the kind of call: sales, service and onboarding, internal, practice or other. Only the kinds you pick here get a score. The rest are kept, just not graded or counted in averages.",
            floors: (include: string) => `Some calls are never scored on their own: calls under 5 minutes, and calls where the rep said less than a tenth of the words. To score one anyway, open it and press "${include}".`,
        },

        // ── Settings › Organization ──
        org: {
            vis: {
                scores_only: "Managers see the scores, the steps done and the growth areas. Not which objections came up, and not the transcript.",
                flagged_moments: "Managers see the scores plus each objection and claim, with the rep's words. Not the full transcript.",
                full_transcripts: "Managers can read the full transcript of every call. Team DNA, exports and the API can use transcripts too.",
            } as Record<string, string>,
            repsTip: "This only changes what reps can read in their app. The coach uses all of it on calls either way.",
            policy: {
                enforced: "Reps pick among the playbooks you assigned them, but can't run a call without one.",
                rep_choice: "Reps can also pick No playbook. Those calls are still coached, but get no adherence score. If Scoring skips calls with no playbook, they get no score at all.",
            } as Record<string, string>,
            saved: "Saved. What managers see changes now. Reps get the other changes on their next call.",
        },

        // ── Scorecard ──
        scorecard: {
            sourceTip: "The text the overall score was graded against: the playbook's goal first, then the stage's goal, then TalkPilot's general criteria.",
            defaultNudge: "Graded on general call quality. To grade calls like this against your own goal, write \"What success looks like\" for the stage or the playbook.",
            defaultNudgeLink: "Open Playbook",
        },
    },
    es: {
        about: (what: string) => `Sobre ${what}`,

        score: {
            overall: "Qué tan buena fue la llamada, de 0 a 100. TalkPilot la califica contra \"Cómo se ve el éxito\" del playbook de la llamada o, si no hay, de su etapa. Si ninguno está definido, juzga la calidad general de la llamada: preguntas, escucha, objeciones y un siguiente paso claro. Romper un límite del playbook lo baja.",
            adherence: "Qué tanto siguió el rep los pasos del playbook, de 0 a 100. Cada paso vale lo mismo: la mitad por hacerlo y la mitad por cubrir sus puntos obligatorios. Los pasos que no aplican a la llamada no cuentan. Una llamada sin playbook no tiene puntaje de adherencia.",
            objections: "Qué tan bien respondió el rep a las objeciones. Cada objeción que puso el cliente se califica: excelente 100, adecuada 70, fuera de guion 30, omitida 0. El puntaje es el promedio. Tu biblioteca de objeciones define qué es una buena respuesta. Una llamada sin objeciones no tiene este puntaje.",
            accuracy: "Cuántas de las afirmaciones del rep sobre el producto coinciden con tus documentos de Conocimiento. La mayoría todavía no se puede verificar, así que tómalo como una señal aproximada.",
            averages: "Los promedios solo cuentan llamadas con puntaje. Las llamadas muy cortas, sin puntaje o que un manager dejó fuera no cuentan.",
            noAdherence: "Esta llamada no usó playbook",
            noObjections: "No hubo objeciones",
        },

        how: {
            title: "Cómo cambia esta página el coaching y los puntajes",
            rows: [
                ["Pasos del playbook", "El coach guía al rep por ellos en vivo. Las llamadas con playbook reciben puntaje de adherencia."],
                ["Cómo se ve el éxito", "La meta contra la que se califica el puntaje general. Defínela en cada etapa o en cada playbook. El texto del playbook tiene prioridad."],
                ["Límites", "Palabras que un rep nunca debe decir, definidas en un playbook. El rep recibe una alerta en vivo y el puntaje general baja."],
                ["Objeciones", "El coach le da al rep tu respuesta cuando aparece la objeción. Las llamadas reciben puntaje de objeciones."],
                ["Conocimiento", "El coach responde preguntas con estos documentos. No cambian los puntajes."],
                ["Frases y tono", "Le dan forma a cómo el coach escribe sus sugerencias. No cambian los puntajes."],
            ] as [string, string][],
            foot: "Los cambios le llegan al rep en su siguiente llamada. Las llamadas que terminen desde ahora se califican con ellos. Las llamadas que ya tienen puntaje lo conservan.",
            scopeLink: "Qué llamadas reciben puntaje",
        },

        editor: {
            steps: "El coach sigue estos pasos en orden durante la llamada. Al terminar, cada paso cuenta para el puntaje de adherencia.",
            required: "Lo que el rep tiene que cubrir en este paso. La mitad de los puntos de adherencia del paso viene de cubrirlo.",
            guardrails: "Palabras que el rep nunca debe decir. Si el rep dice una, recibe una alerta en vivo y aparece en el scorecard. Advertir y Marcar cuentan como una falta normal: el puntaje general suele bajar a 69 o menos. Escalar cuenta como crítica: suele quedar por debajo de 50.",
            stage: "Las llamadas con este playbook usan el tono y el \"Cómo se ve el éxito\" de esta etapa. El coach también recibe las objeciones de esta etapa.",
        },

        stage: {
            successTip: "TalkPilot califica el puntaje general de cada llamada de esta etapa contra este texto. Una llamada es de esta etapa cuando su playbook está en esta etapa. Si no tiene playbook, TalkPilot decide la etapa por la transcripción.",
            overridden: (names: string) => `Estos playbooks tienen su propia meta, así que sus llamadas usan esa: ${names}.`,
            toneTip: "Solo el coach en vivo usa el tono, en las llamadas cuyo playbook está en esta etapa. No cambia ningún puntaje.",
            objectionsTip: "Las objeciones de esta etapa le llegan al coach solo en llamadas de esta etapa. Las objeciones para todas las etapas llegan a todas las llamadas. La calificación siempre usa toda tu biblioteca.",
            alertNoSuccess: (names: string) => `Todavía sin "Cómo se ve el éxito": ${names}. Esas llamadas se califican por la calidad general de la llamada.`,
        },

        objections: {
            graded: "Al terminar la llamada, cada objeción que puso el cliente se califica contra estas respuestas, aunque no esté en tu biblioteca. Eso da el puntaje de objeciones.",
            severityTip: "Las objeciones críticas van primero en lo que leen el coach y la calificación, y van marcadas como críticas. Úsalo para las objeciones que te hacen perder ventas.",
        },

        scoring: {
            whichTip: "Después de cada llamada, TalkPilot lee la transcripción y decide el tipo de llamada: ventas, servicio y onboarding, interna, práctica u otra. Solo los tipos que elijas aquí reciben puntaje. Las demás se guardan, pero no se califican ni cuentan en los promedios.",
            floors: (include: string) => `Algunas llamadas nunca se califican solas: las de menos de 5 minutos y aquellas en las que el rep dijo menos de una décima parte de las palabras. Para calificar una de todos modos, ábrela y presiona "${include}".`,
        },

        org: {
            vis: {
                scores_only: "Los managers ven los puntajes, los pasos cumplidos y las áreas de mejora. No ven qué objeciones salieron ni la transcripción.",
                flagged_moments: "Los managers ven los puntajes y cada objeción y afirmación, con las palabras del rep. No ven la transcripción completa.",
                full_transcripts: "Los managers pueden leer la transcripción completa de cada llamada. Team DNA, las exportaciones y la API también pueden usar las transcripciones.",
            } as Record<string, string>,
            repsTip: "Esto solo cambia lo que el rep puede leer en su app. El coach lo usa todo en las llamadas de cualquier forma.",
            policy: {
                enforced: "Los reps eligen entre los playbooks que les asignaste, pero no pueden hacer una llamada sin uno.",
                rep_choice: "Los reps también pueden elegir Sin playbook. Esas llamadas reciben coaching, pero no puntaje de adherencia. Si Calificación no califica llamadas sin playbook, no reciben ningún puntaje.",
            } as Record<string, string>,
            saved: "Guardado. Lo que ven los managers cambia ya. Los reps reciben los demás cambios en su siguiente llamada.",
        },

        scorecard: {
            sourceTip: "El texto contra el que se calificó el puntaje general: primero la meta del playbook, luego la de la etapa y luego los criterios generales de TalkPilot.",
            defaultNudge: "Calificada por la calidad general de la llamada. Para calificar llamadas como esta contra tu propia meta, escribe \"Cómo se ve el éxito\" en la etapa o en el playbook.",
            defaultNudgeLink: "Abrir Playbook",
        },
    },
} satisfies Record<Locale, unknown>

export type ExplainCopy = typeof COPY.en
export function explainCopy(locale: Locale): ExplainCopy { return COPY[locale] as ExplainCopy }
