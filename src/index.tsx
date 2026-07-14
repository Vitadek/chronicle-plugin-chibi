import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { definePlugin, PLUGIN_API_VERSION, type PluginContext } from '@chronicle/plugin-api';
import { IDLE, ATTACK, DIALOGUE, BOOK } from './sprites';

/**
 * Chibi Assistant — a pixel-art companion that sits in the corner of the
 * workspace, reacts to what you're writing, and (on request) reads a passage
 * back to you with a line of feedback.
 *
 * It is also the reference Chronicle plugin: plain TSX in a git repo, importing
 * only host-provided modules (react, motion/react, @chronicle/plugin-api). The
 * Chronicle server compiles it with esbuild; the app evaluates it against its
 * own React instance. No build tooling on the author's side.
 *
 * Slots demonstrated: `companion` (a floating overlay), `slashCommands`
 * (#!/chibi_rename), and persisted `state`.
 *
 * ── Two things this plugin is deliberately careful about ──────────────────
 *
 * 1. ALL styling is in the <style> block below, not Tailwind classes.
 *    Tailwind never scans plugin source, so a utility class only exists at
 *    runtime if the HOST app happens to use it somewhere. Chibi used to live
 *    inside the Chronicle repo, where Tailwind's automatic source detection
 *    picked its classes up; the moment it moved out, `w-32`, `bottom-8`,
 *    `bg-amber-500` and friends stopped existing and the companion rendered as
 *    an unpositioned pile. Authored CSS always works. See PLUGINS.md → Styling.
 *
 * 2. The sprite sheets are inlined as base64 data URIs (src/sprites.ts).
 *    A plugin cannot serve static assets, so an <img src="/plugins/chibi/...">
 *    would only resolve on a server that shipped those PNGs itself.
 */

type ChibiMood = 'IDLE' | 'WRITING' | 'THINKING' | 'HAPPY' | 'TALKING' | 'ALERT' | 'TIRED';

interface ChibiState {
  petName?: string;
  totalInteractions?: number;
}

const cn = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

/**
 * The whole visual identity of the companion. Frame counts are baked into the
 * keyframes: each sheet is a horizontal strip of 128px cells (64px for the
 * book), so the end background-position is -(frames × cell width) and the
 * `steps()` count must match the frame count exactly, or the loop tears.
 *
 *   Idle     9 frames × 128px = 1152    Attack    8 × 128 = 1024
 *   Dialogue 11 frames × 128px = 1408   Book     10 ×  64 =  640
 */
const STYLES = `
  @keyframes chibi-idle    { from { background-position: 0px; } to { background-position: -1152px; } }
  @keyframes chibi-attack  { from { background-position: 0px; } to { background-position: -1024px; } }
  @keyframes chibi-talking { from { background-position: 0px; } to { background-position: -1408px; } }
  @keyframes chibi-book    { from { background-position: 0px; } to { background-position: -640px; } }

  .chibi-root {
    position: fixed; bottom: 2rem; right: 2rem; z-index: 50;
    display: flex; flex-direction: column; align-items: center;
    pointer-events: none;
  }
  .chibi-bubble {
    margin-bottom: 0.75rem; padding: 0.5rem 1rem;
    background: #171717; border: 1px solid rgba(255,255,255,0.12);
    border-radius: 1rem; box-shadow: 0 20px 40px -12px rgba(0,0,0,0.6);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px; line-height: 1.5; color: #fbbf24;
    text-align: center; max-width: 200px;
    pointer-events: auto;
  }
  .chibi-body {
    position: relative; width: 128px; height: 128px;
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; user-select: none; pointer-events: auto;
  }
  .chibi-sprite {
    width: 128px; height: 128px;
    image-rendering: pixelated;
    background-size: auto 128px; background-repeat: no-repeat;
  }
  .chibi-idle    { background-image: url('${IDLE}');     animation: chibi-idle 1.2s steps(9) infinite; }
  .chibi-writing { background-image: url('${ATTACK}');   animation: chibi-attack 0.6s steps(8) infinite; }
  .chibi-talking { background-image: url('${DIALOGUE}'); animation: chibi-talking 1s steps(11) infinite; }
  .chibi-alert   { background-image: url('${DIALOGUE}'); animation: chibi-talking 0.5s steps(11) infinite;
                   filter: sepia(1) saturate(5) hue-rotate(-50deg); }
  .chibi-tired   { background-image: url('${IDLE}');     animation: chibi-idle 3s steps(9) infinite; opacity: 0.6; }
  .chibi-book {
    position: absolute; bottom: 10px; right: -10px; z-index: 20;
    width: 64px; height: 64px;
    background-image: url('${BOOK}');
    background-size: auto 64px; image-rendering: pixelated;
    animation: chibi-book 0.8s steps(10) infinite;
  }
  .chibi-level {
    position: absolute; top: 1rem; right: 1rem; z-index: 20;
    padding: 1px 6px; border-radius: 999px;
    background: #f59e0b; color: #000;
    border: 1px solid rgba(0,0,0,0.2);
    box-shadow: 0 4px 8px -2px rgba(0,0,0,0.4);
    font-size: 9px; font-weight: 900; line-height: 1.4;
  }

  /* Respect the OS setting: a looping sprite in the corner of the screen is
     exactly the kind of motion this exists to suppress. */
  @media (prefers-reduced-motion: reduce) {
    .chibi-sprite, .chibi-book { animation: none; }
  }
`;

const Companion: React.FC<PluginContext> = (ctx) => {
  const { editor, state, services } = ctx;
  const [mood, setMood] = useState<ChibiMood>('IDLE');
  const [comment, setComment] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);

  const lastPos = useRef(0);
  const velocityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const happyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current = () => (state.get() as ChibiState) || {};
  const petName = current().petName || 'ChronicleBot';
  const interactions = current().totalInteractions || 0;

  /** Local, zero-token mood heuristics over the recent text. */
  const runLocalHeuristics = useCallback(() => {
    if (!editor) return;
    const text = editor.getText().slice(-1000).toLowerCase();

    const quoteCount = (text.match(/"/g) || []).length;
    const dialogueDensity = quoteCount / Math.max(1, text.length / 50);
    const combat = ['blade', 'blood', 'sword', 'strike', 'kill', 'fight', 'enemy', 'shield'];
    const hasCombat = combat.some((w) => text.includes(w));
    const hour = new Date().getHours();
    const isLate = hour < 5 || hour > 23;

    if (isLate && mood === 'IDLE') {
      setMood('TIRED');
    } else if (hasCombat && mood === 'IDLE') {
      setComment('Whoa, getting intense!');
      setMood('ALERT');
      setTimeout(() => setComment(null), 3000);
    } else if (dialogueDensity > 0.5 && mood === 'IDLE') {
      setMood('TALKING');
      setTimeout(() => setMood('IDLE'), 5000);
    }
  }, [editor, mood]);

  /** Ask the host's AI service for a line of encouragement about the prose. */
  const askForFeedback = useCallback(async () => {
    if (isAiLoading || !editor) return;
    if (!services.ai.available) {
      setComment('AI is switched off on this instance.');
      setMood('IDLE');
      setTimeout(() => setComment(null), 4000);
      return;
    }

    setIsAiLoading(true);
    setMood('THINKING');
    setComment('Let me read this real quick...');

    try {
      const sample = editor.getText().slice(-10000);
      const reply = await services.ai.respond(
        `Read the following story excerpt. Give one short, supportive sentence of feedback. ` +
        `Mention one specific detail, character, or event you liked, to prove you read it. ` +
        `Keep it under 20 words.\n\nEXCERPT:\n${sample}`,
        `You are an encouraging and observant JRPG companion named ${petName}.`,
      );
      setComment(reply || "I've got nothing to say right now.");
      setMood('TALKING');
      if (happyTimer.current) clearTimeout(happyTimer.current);
      happyTimer.current = setTimeout(() => {
        setMood('IDLE');
        setComment(null);
      }, 8000);
    } catch {
      setComment("Muses aren't talking to me right now.");
      setMood('IDLE');
    } finally {
      setIsAiLoading(false);
    }
  }, [editor, isAiLoading, petName, services]);

  useEffect(() => {
    if (!editor) return;
    lastPos.current = editor.state.selection.from;

    const handleTransaction = () => {
      const pos = editor.state.selection.from;
      if (Math.abs(pos - lastPos.current) > 5) {
        if (!['WRITING', 'HAPPY', 'THINKING', 'TALKING', 'ALERT'].includes(mood)) setMood('WRITING');
        lastPos.current = pos;
        if (velocityTimer.current) clearTimeout(velocityTimer.current);
        velocityTimer.current = setTimeout(() => {
          if (mood === 'WRITING') {
            setMood('IDLE');
            runLocalHeuristics();
          }
        }, 3000);
      }
    };
    const onAiStart = () => setMood('THINKING');
    const onAiEnd = () => {
      setMood('HAPPY');
      if (happyTimer.current) clearTimeout(happyTimer.current);
      happyTimer.current = setTimeout(() => setMood('IDLE'), 5000);
    };

    editor.on('transaction', handleTransaction);
    window.addEventListener('chronicle:ai-start', onAiStart);
    window.addEventListener('chronicle:ai-end', onAiEnd);
    return () => {
      editor.off('transaction', handleTransaction);
      window.removeEventListener('chronicle:ai-start', onAiStart);
      window.removeEventListener('chronicle:ai-end', onAiEnd);
      if (velocityTimer.current) clearTimeout(velocityTimer.current);
      if (happyTimer.current) clearTimeout(happyTimer.current);
    };
  }, [editor, mood, runLocalHeuristics]);

  return (
    <div className="chibi-root">
      <style>{STYLES}</style>

      <AnimatePresence>
        {(mood === 'THINKING' || mood === 'HAPPY' || mood === 'WRITING' || mood === 'ALERT' || comment) && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.8 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 5, scale: 0.8 }}
            className="chibi-bubble"
          >
            {comment || (
              <>
                {mood === 'THINKING' && 'Consulting the muses...'}
                {mood === 'WRITING' && 'Frantic scribbling...'}
                {mood === 'HAPPY' && `Great work, ${petName}!`}
                {mood === 'ALERT' && 'WHOA! Did you see that?'}
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div
        animate={{
          y: mood === 'WRITING' ? [0, -4, 0] : [0, -2, 0],
          scale: mood === 'HAPPY' ? [1, 1.1, 1] : 1,
        }}
        className="chibi-body"
        onClick={() => {
          if (mood === 'IDLE' || mood === 'TIRED') {
            void askForFeedback();
          } else {
            setMood('HAPPY');
            if (happyTimer.current) clearTimeout(happyTimer.current);
            happyTimer.current = setTimeout(() => setMood('IDLE'), 3000);
            state.set({ ...current(), totalInteractions: interactions + 1 });
          }
        }}
      >
        <div
          className={cn(
            'chibi-sprite',
            (mood === 'IDLE' || mood === 'HAPPY' || mood === 'THINKING') && 'chibi-idle',
            mood === 'WRITING' && 'chibi-writing',
            mood === 'TALKING' && 'chibi-talking',
            mood === 'ALERT' && 'chibi-alert',
            mood === 'TIRED' && 'chibi-tired',
          )}
        />
        {mood === 'WRITING' && <div className="chibi-book" />}
        {interactions > 0 && mood !== 'WRITING' && (
          <div className="chibi-level">Lv.{Math.floor(interactions / 10) + 1}</div>
        )}
      </motion.div>
    </div>
  );
};

export default definePlugin<ChibiState>({
  apiVersion: PLUGIN_API_VERSION,
  id: 'chronicle.chibi',
  name: 'Chibi Assistant',
  description: 'Pixel-art workspace companion. Reacts to your writing, and reads a passage back to you on request.',
  defaultState: { petName: 'ChronicleBot', totalInteractions: 0 },
  contributes: {
    companion: Companion,
    slashCommands: [
      {
        name: 'chibi_rename',
        description: 'Rename your companion — #!/chibi_rename <name>',
        run: (ctx, args) => {
          const name = args.join(' ').trim();
          if (!name) {
            ctx.services.toast('Usage: #!/chibi_rename <name>', 'error');
            return;
          }
          ctx.state.set({ ...(ctx.state.get() as ChibiState), petName: name });
          ctx.services.toast(`Companion renamed to ${name}.`);
        },
      },
    ],
  },
});
