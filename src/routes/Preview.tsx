import { type FormEvent, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import GameView from "../components/GameView";
import ProjectCard from "../components/ProjectCard";
import { loadPreview, previewKey, type Preview as PreviewData } from "../data/previews";

// What the last accepted code opens, kept for this tab only: a reload or a link to one game doesn't ask again, and
// closing the tab forgets it. The code itself is never kept.
const REMEMBERED = "oceanroot.preview";
const remembered = () => {
  try {
    return sessionStorage.getItem(REMEMBERED);
  } catch {
    return null; // storage switched off: the page asks each time
  }
};
const remember = (key: string | null) => {
  try {
    if (key) sessionStorage.setItem(REMEMBERED, key);
    else sessionStorage.removeItem(REMEMBERED);
  } catch {
    // storage switched off
  }
};

const UNREACHABLE = "We couldn't reach the preview server. Check your connection and try again in a minute.";

type State =
  | { status: "checking" }
  | { status: "locked"; error?: string }
  | { status: "open"; preview: PreviewData };

/**
 * /preview and /preview/<slug>: unreleased work for partners, behind an access code. Linked from nowhere on the site.
 * How the code works is in src/data/previews.ts.
 */
export default function Preview() {
  const { slug } = useParams();
  const [state, setState] = useState<State>(() =>
    remembered() ? { status: "checking" } : { status: "locked" }
  );
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const game =
    state.status === "open" && slug
      ? state.preview.games.find((g) => g.slug === slug)
      : undefined;

  // Search engines are asked to leave this page out.
  useEffect(() => {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    document.head.appendChild(robots);
    return () => robots.remove();
  }, []);

  // A game's page names itself (GameView); the rest of this page has one title.
  useEffect(() => {
    if (game) return;
    document.title = "Private preview | OceanRoot Productions";
    return () => {
      document.title = "OceanRoot Productions";
    };
  }, [game]);

  // After a reload, reopen what this tab had open.
  useEffect(() => {
    const key = remembered();
    if (!key) return;
    let left = false;
    loadPreview(key).then(
      (preview) => {
        if (left) return;
        if (preview) {
          setState({ status: "open", preview });
        } else {
          remember(null); // unpublished since
          setState({ status: "locked" });
        }
      },
      () => {
        if (!left) setState({ status: "locked", error: UNREACHABLE });
      }
    );
    return () => {
      left = true;
    };
  }, []);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    try {
      const key = await previewKey(code);
      const preview = await loadPreview(key);
      if (preview) {
        remember(key);
        setCode("");
        setState({ status: "open", preview });
      } else {
        setState({
          status: "locked",
          error: "That code didn't open anything. Check it and try again.",
        });
      }
    } catch {
      setState({ status: "locked", error: UNREACHABLE });
    } finally {
      setBusy(false);
    }
  };

  const lock = () => {
    remember(null);
    setState({ status: "locked" });
  };

  if (game) {
    return (
      <GameView
        key={game.slug}
        game={game}
        src={game.build}
        trailer={game.trailer}
        back={{ to: "/preview", label: "All previews" }}
        playerCaption="Private preview · Runs in your browser"
      />
    );
  }

  return (
    <div className="relative">
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-b from-deep-ocean/25 via-ink to-ink" />
        <div className="absolute -left-24 -top-32 h-80 w-80 rounded-full bg-coral-accent/10 blur-3xl" />
        <div className="absolute -right-24 top-1/3 h-96 w-96 rounded-full bg-aqua/[0.06] blur-3xl" />
      </div>

      {state.status === "open" ? (
        <div className="relative mx-auto max-w-6xl px-4 pb-20 pt-24 sm:pb-28 sm:pt-28">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-heading text-sm tracking-[0.3em] text-aqua/70">
                PRIVATE PREVIEW
              </p>
              <h1 className="mt-3 font-heading text-3xl font-bold text-seafoam sm:text-5xl">
                {state.preview.title}
              </h1>
              <p className="mt-2 max-w-2xl text-white/60 sm:text-lg">
                {state.preview.note ??
                  "Work in progress, playable in your browser. Pick one to try it."}
              </p>
            </div>
            <button
              type="button"
              onClick={lock}
              className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm text-seafoam transition-colors hover:border-white/30 hover:bg-white/10"
            >
              Lock this page
            </button>
          </div>

          {slug ? (
            <p className="mt-8 rounded-2xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm text-coral-accent">
              There's no preview at this address. Here is what your code opens.
            </p>
          ) : null}

          <div className="mt-8 grid gap-6 md:grid-cols-2">
            {state.preview.games.map((g) => (
              <ProjectCard
                key={g.slug}
                title={g.title}
                cover={g.cover}
                tags={g.tags}
                link={`/preview/${g.slug}`}
              />
            ))}
          </div>

          <p className="mt-10 text-sm text-white/40">
            Shared in confidence. Please don't pass on this page or its
            access code.
          </p>
        </div>
      ) : (
        <div className="relative mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-4 pb-20 pt-28">
          <p className="font-heading text-sm tracking-[0.3em] text-aqua/70">
            PRIVATE PREVIEW
          </p>
          <h1 className="mt-4 font-heading text-3xl font-bold text-seafoam sm:text-4xl">
            Enter your access code
          </h1>
          <p className="mt-3 text-white/60">
            This page holds work in progress that we share with our partners.
            Enter the code we sent you to see it.
          </p>

          {state.status === "checking" ? (
            <p className="mt-8 text-sm text-white/50">Opening…</p>
          ) : (
            <form onSubmit={unlock} className="mt-8">
              <label
                htmlFor="preview-code"
                className="text-xs uppercase tracking-[0.22em] text-white/40"
              >
                Access code
              </label>
              <div className="mt-2 flex gap-3">
                <input
                  id="preview-code"
                  type="password"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  autoFocus
                  className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/5 px-5 py-3 text-seafoam outline-none transition-colors focus:border-aqua/60"
                />
                <button
                  type="submit"
                  disabled={busy || !code.trim()}
                  className="rounded-full bg-seafoam px-6 py-3 text-sm font-semibold text-ink transition-all duration-300 hover:-translate-y-0.5 hover:shadow-glow disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0 disabled:hover:shadow-none"
                >
                  {busy ? "Checking…" : "Open"}
                </button>
              </div>
              {state.error ? (
                <p role="alert" className="mt-3 text-sm text-coral-accent">
                  {state.error}
                </p>
              ) : null}
            </form>
          )}

          <p className="mt-8 text-sm text-white/40">
            No code?{" "}
            <Link
              to={{ pathname: "/", hash: "#contact" }}
              className="text-white/60 underline-offset-4 transition-colors hover:text-seafoam hover:underline"
            >
              Get in touch
            </Link>{" "}
            and we'll sort it out.
          </p>
        </div>
      )}
    </div>
  );
}
