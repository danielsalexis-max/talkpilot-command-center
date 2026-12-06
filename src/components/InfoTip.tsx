"use client"

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"

/// A small "i" next to a label that says what the thing changes (D-1171).
///
/// Opens on hover, on keyboard focus, and on tap (touch screens have no
/// hover): a tap pins it open until the next tap, Escape, or a tap outside.
/// The text is linked to the button with aria-describedby, so a screen reader
/// reads it on focus.
///
/// The bubble is portalled to <body> with fixed coordinates, because most
/// places that need it sit in tables or cards with overflow hidden, where an
/// absolutely positioned bubble gets clipped. It goes above the icon, or below
/// when there is no room above, and is kept inside the window.
export function InfoTip({ label, children, className = "" }: {
    /// What the button is about, for screen readers ("About Adherence").
    label: string
    children: ReactNode
    className?: string
}) {
    const id = useId()
    const btn = useRef<HTMLButtonElement>(null)
    const bubble = useRef<HTMLSpanElement>(null)
    const [hover, setHover] = useState(false)
    const [focus, setFocus] = useState(false)
    const [pinned, setPinned] = useState(false)
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
    const [mounted, setMounted] = useState(false)
    const open = hover || focus || pinned

    useEffect(() => { setMounted(true) }, [])

    const place = useCallback(() => {
        const b = btn.current, t = bubble.current
        if (!b || !t) return
        const r = b.getBoundingClientRect()
        const w = t.offsetWidth, h = t.offsetHeight
        const gap = 8, margin = 8
        const above = r.top - h - gap
        const top = above >= margin ? above : r.bottom + gap
        const left = Math.min(Math.max(r.left + r.width / 2 - w / 2, margin), window.innerWidth - w - margin)
        setPos({ top, left })
    }, [])

    useLayoutEffect(() => { if (open) place(); else setPos(null) }, [open, place])

    useEffect(() => {
        if (!open) return
        const close = () => { setHover(false); setPinned(false) }
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); setFocus(false); btn.current?.blur() } }
        const onDown = (e: PointerEvent) => {
            const n = e.target as Node
            if (!btn.current?.contains(n) && !bubble.current?.contains(n)) { close(); setFocus(false) }
        }
        window.addEventListener("keydown", onKey)
        window.addEventListener("pointerdown", onDown)
        window.addEventListener("scroll", place, true)
        window.addEventListener("resize", place)
        return () => {
            window.removeEventListener("keydown", onKey)
            window.removeEventListener("pointerdown", onDown)
            window.removeEventListener("scroll", place, true)
            window.removeEventListener("resize", place)
        }
    }, [open, place])

    return (
        <>
            <button ref={btn} type="button" aria-label={label}
                aria-describedby={open ? id : undefined}
                aria-expanded={pinned}
                onMouseEnter={() => setHover(true)}
                onMouseLeave={() => setHover(false)}
                onFocus={() => setFocus(true)}
                onBlur={() => setFocus(false)}
                onClick={e => {
                    // Inside a <label> or <summary> a click would also toggle
                    // the control the tip sits next to.
                    e.preventDefault(); e.stopPropagation()
                    if (pinned) { setPinned(false); setHover(false); setFocus(false) } else setPinned(true)
                }}
                className={`inline-flex items-center justify-center align-middle w-5 h-5 -my-1 rounded-full text-[var(--color-muted)] hover:text-[var(--color-accent)] focus-visible:text-[var(--color-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors shrink-0 ${className}`}>
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <circle cx="8" cy="8" r="6.75" />
                    <path d="M8 7.25v4" strokeLinecap="round" />
                    <circle cx="8" cy="4.9" r="0.6" fill="currentColor" stroke="none" />
                </svg>
            </button>
            {mounted && open && createPortal(
                <span ref={bubble} id={id} role="tooltip"
                    onMouseEnter={() => setHover(true)}
                    onMouseLeave={() => setHover(false)}
                    style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
                    className="z-[100] block w-max max-w-[min(18rem,calc(100vw-16px))] rounded-lg bg-[#0E182B] text-white text-[12.5px] leading-snug font-normal normal-case tracking-normal text-left px-3 py-2 shadow-lg whitespace-normal">
                    {children}
                </span>,
                document.body,
            )}
        </>
    )
}

/// A label followed by its InfoTip, kept on one line.
export function WithTip({ children, tip, label }: { children: ReactNode; tip: ReactNode; label: string }) {
    return (
        <span className="inline-flex items-center gap-1">
            {children}
            <InfoTip label={label}>{tip}</InfoTip>
        </span>
    )
}
