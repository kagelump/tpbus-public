import './debug.css';
import { debugField, setDebugField } from './debugfield';
import { tune, setTune, resetTune, onTune } from './tune';
import { PARAMS } from './tune-params';
import { PERF_FLAGS, perfFlagSource, setPerfFlag } from '../perf';
import {
  journeyAlert,
  journeyBar,
  journeyBell,
  rideTrace,
  setJourneyAlert,
  setJourneyBar,
  setJourneyBell,
  setRideTrace,
} from './journey-variants';
import { intercityMode, setIntercityMode } from './intercity-mode';
import type { IntercityMode } from '../core/intercity-arrivals';
/**
 * Debug tools, in the Developer options page (⋯ → Settings) (dev and VITE_DEBUG builds only), grouped: tuning (a floating panel of sliders for
 * the presentation parameters in ui/tune.ts, kept beside the map so changes are visible; values persist in localStorage and "Copy"
 * puts them on the clipboard as JSON), map overlays, and the perf A/B flags (perf.ts; saved here, applied on reload).
 */
export const debugEnabled = () => import.meta.env.DEV || import.meta.env.VITE_DEBUG === '1'; // not reachable from a release build (no ?debug)
/** The native map experiments the Developer options page switches; bootstrap.ts passes renderers/native-experiments.ts (ui/ does not import renderers/). */
export interface NativeExperimentSwitches {
  labelsAvoidBusPaths(): 'off' | 'near' | 'all';
  setLabelsAvoidBusPaths(mode: 'off' | 'near' | 'all'): void;
}
/**
 * The map backend (src/app/platform.ts, step 3.6c): the one this page runs and why, and the choice kept for the next launches (null: the
 * default). `?map=` overrides a kept choice.
 */
export interface MapBackendSwitch {
  readonly kind: string;
  readonly source: string;
  readonly kinds: readonly string[];
  stored(): string | null;
  store(kind: string | null): void;
}
/** A `?record` page's recording (src/app/dev-data.ts): what it holds so far, and a download of it. */
export interface SessionRecording {
  describe(): string;
  save(): void;
}
/** The native get-off reminder's kept ride traces: hands them to the share sheet, resolving with how many (0: none kept). */
export interface RideTraces {
  share(): Promise<number>;
}
export function mountDebug(
  host: HTMLElement,
  closeDialog: () => void,
  native: NativeExperimentSwitches,
  backend: MapBackendSwitch,
  recording?: SessionRecording,
  traces?: RideTraces,
) {
  const root = document.createElement('div');
  root.id = 'dbg';
  const panel = document.createElement('div');
  panel.id = 'dbg-panel';
  panel.hidden = true;
  const head = document.createElement('div');
  head.className = 'dbg-head';
  head.innerHTML = '<b>Debug · tuning</b>';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'Reset';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Close tuning');
  head.append(copy, reset, close);
  panel.appendChild(head);
  const inputs = new Map<string, { range: HTMLInputElement; out: HTMLElement }>();
  let group = '';
  for (const p of PARAMS) {
    if (p.group !== group) {
      group = p.group;
      const h = document.createElement('h4');
      h.textContent = group;
      panel.appendChild(h);
    }
    const row = document.createElement('label');
    row.className = 'dbg-row';
    if (p.hint) row.title = p.hint;
    const name = document.createElement('span');
    name.textContent = p.label;
    const out = document.createElement('output');
    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(p.min);
    range.max = String(p.max);
    range.step = String(p.step);
    range.value = String(tune[p.key]);
    const show = () => {
      out.textContent = String(+tune[p.key]!.toFixed(2)) + (tune[p.key] === p.def ? '' : ' •');
    };
    show();
    range.addEventListener('input', () => {
      setTune(p.key, Number(range.value));
      show();
    });
    range.addEventListener('pointerdown', () => panel.classList.add('peek'));
    for (const ev of ['pointerup', 'pointercancel', 'change']) range.addEventListener(ev, () => panel.classList.remove('peek')); // see-through while dragging, to watch the map
    row.append(name, out, range);
    panel.appendChild(row);
    inputs.set(p.key, { range, out });
  }
  onTune(k => {
    document.documentElement.style.setProperty('--lead', String(tune.leaderOpacity));
    if (k === '*')
      for (const p of PARAMS) {
        const i = inputs.get(p.key)!;
        i.range.value = String(tune[p.key]);
        i.out.textContent = String(tune[p.key]);
      }
  });
  reset.addEventListener('click', () => resetTune());
  copy.addEventListener('click', async () => {
    const t = JSON.stringify(tune, null, 1);
    try {
      await navigator.clipboard.writeText(t);
      copy.textContent = 'Copied';
    } catch {
      console.log(t);
      copy.textContent = 'See console';
    }
    setTimeout(() => (copy.textContent = 'Copy'), 1500);
  });
  close.addEventListener('click', () => (panel.hidden = true));

  // The Developer options page: one section per kind of tool.
  const section = (title: string) => {
    const h = document.createElement('h3');
    h.className = 'dbg-section';
    h.textContent = title;
    host.appendChild(h);
  };
  /** A switch styled like the feature switches (.lab): name, description, aria-checked. */
  const toggle = (id: string, name: string, desc: string, on: boolean, onClick: (b: HTMLButtonElement) => void) => {
    const b = document.createElement('button');
    b.id = id;
    b.type = 'button';
    b.className = 'lab';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    const n = document.createElement('span'),
      d = document.createElement('small');
    n.className = 'lab-name';
    n.textContent = name;
    d.className = 'lab-desc';
    d.textContent = desc;
    b.append(n, d);
    b.addEventListener('click', () => onClick(b));
    host.appendChild(b);
    return b;
  };

  section('Tuning');
  const open = document.createElement('button');
  open.id = 'dbg-btn';
  open.type = 'button';
  open.className = 'dbg-action';
  open.textContent = 'Open tuning sliders';
  open.addEventListener('click', () => {
    panel.hidden = false;
    closeDialog(); // the sliders float over the map, which a modal dialog would cover
  });
  host.appendChild(open);

  section('Map overlays');
  toggle(
    'dbg-field-btn',
    'Obstacle distance field',
    'Overlay the stop view with each point’s distance to the nearest obstacle (what the label placer avoids).',
    debugField.on,
    b => {
      setDebugField(!debugField.on);
      b.setAttribute('aria-checked', String(debugField.on));
    },
  );

  // Native map experiments: applied at once through the render profile (renderers/native-experiments.ts).
  const avoid = toggle(
    'dbg-labels-avoid-btn',
    'Labels avoid bus paths (iOS native map)',
    'Stop names, route-stop names, pills and basemap labels keep off the road each bus is about to drive (every bus, 250 m ahead), except right beside a pill’s own stop.',
    native.labelsAvoidBusPaths() !== 'off',
    b => {
      const on = b.getAttribute('aria-checked') !== 'true';
      native.setLabelsAvoidBusPaths(on ? 'all' : 'off');
      b.setAttribute('aria-checked', String(on));
    },
  );
  avoid.dataset.experiment = 'native';

  section('Map backend');
  const running = document.createElement('p');
  running.className = 'dbg-note';
  running.id = 'dbg-map-kind-now';
  running.textContent = `Running ${backend.kind} (${backend.source}). A choice here applies on reloading with the button below, which drops ?map= from the URL.`;
  const pick = document.createElement('select');
  pick.id = 'dbg-map-kind';
  pick.className = 'dbg-action';
  for (const k of ['', ...backend.kinds]) pick.add(new Option(k || 'default (native where installed, else gl)', k));
  pick.value = backend.kinds.includes(backend.stored() ?? '') ? backend.stored()! : '';
  const reloadMap = document.createElement('button');
  reloadMap.type = 'button';
  reloadMap.className = 'dbg-action';
  reloadMap.textContent = 'Reload with this map';
  reloadMap.addEventListener('click', () => {
    const url = new URL(location.href);
    url.searchParams.delete('map'); // ?map= would win over the choice
    location.replace(url);
  });
  pick.addEventListener('change', () => backend.store(pick.value || null));
  host.append(running, pick, reloadMap);

  // Keelung eBus (the Taipei–Keelung intercity buses): which source the intercity rows may use. Applies at the next refresh of the stop or route in view.
  section('Keelung buses');
  const klNote = document.createElement('p');
  klNote.className = 'dbg-note';
  klNote.textContent =
    'Auto: the live feed where it is fresh, else the timetable (marked). Live only: no timetable fallback (a stale or missing feed shows 無資料). Timetable only: never ask the live feed.';
  const klPick = document.createElement('select');
  klPick.id = 'dbg-intercity-mode';
  klPick.className = 'dbg-action';
  klPick.setAttribute('aria-label', 'Keelung bus time source');
  for (const [v, name] of [
    ['auto', 'Auto (live, else timetable)'],
    ['live', 'Keelung eBus live only'],
    ['schedule', 'Timetable only'],
  ] as const)
    klPick.add(new Option(name, v));
  klPick.value = intercityMode();
  klPick.addEventListener('change', () => setIntercityMode(klPick.value as IntercityMode));
  host.append(klNote, klPick);

  // Journey mode review variants: the decided design is the default; each switch shows the alternative.
  section('Journey mode variants');
  const variant = (id: string, name: string, desc: string, on: () => boolean, set: (on: boolean) => void) =>
    toggle(id, name, desc, on(), b => {
      const next = b.getAttribute('aria-checked') !== 'true';
      set(next);
      b.setAttribute('aria-checked', String(next));
    });
  variant(
    'dbg-journey-bell',
    'Bell on every row',
    'Every stop in the route list gets a bell, so one tap turns the alert on. Off: the bell sits in the expanded row only.',
    () => journeyBell() === 'list',
    on => setJourneyBell(on ? 'list' : 'row'),
  );
  variant(
    'dbg-journey-bar',
    'Journey bar at the bottom',
    'The bar showing the current journey sits above the bottom edge. Off: at the top of the screen.',
    () => journeyBar() === 'bottom',
    on => setJourneyBar(on ? 'bottom' : 'top'),
  );
  variant(
    'dbg-journey-alert',
    'Alert by notification (iOS)',
    'Always alert with a notification, as before. Off: the Live Activity alerts while it runs, and the notification is the fallback. Applies to the next reminder.',
    () => journeyAlert() === 'notification',
    on => setJourneyAlert(on ? 'notification' : 'auto'),
  );

  if (traces) {
    // Field tests of the get-off alert: the native reminder keeps each ride's fixes and decisions on the device; Share sends them on.
    section('Ride traces');
    variant(
      'dbg-ride-trace',
      'Record ride traces',
      'Each get-off reminder keeps a trace on this device: every location fix, what the reminder made of it, and how it ended (the last 10 rides). Nothing is uploaded. Applies to the next reminder.',
      rideTrace,
      setRideTrace,
    );
    const result = document.createElement('p');
    result.className = 'dbg-note';
    const share = document.createElement('button');
    share.id = 'dbg-share-traces';
    share.type = 'button';
    share.className = 'dbg-action';
    share.textContent = 'Share ride traces';
    share.addEventListener('click', () => {
      traces.share().then(
        count =>
          (result.textContent = count ? `${count} ride ${count === 1 ? 'trace' : 'traces'} offered to share.` : 'No ride traces kept yet.'),
        e => (result.textContent = `Could not share: ${e instanceof Error ? e.message : String(e)}`),
      );
    });
    host.append(share, result);
  }

  if (recording) {
    // `?record`: the feeds downloaded so far, as a session file for `?replay=` (put it in app/fixtures/sessions/).
    section('Recorded session');
    const what = document.createElement('p');
    what.className = 'dbg-note';
    const save = document.createElement('button');
    save.id = 'dbg-save-session';
    save.type = 'button';
    save.className = 'dbg-action';
    save.textContent = 'Save session';
    save.addEventListener('click', () => {
      what.textContent = recording.describe();
      recording.save();
    });
    what.textContent = recording.describe();
    host.append(what, save);
  }

  section('Perf A/B flags');
  const note = document.createElement('p');
  note.className = 'dbg-note';
  note.textContent = 'Read at startup: a change applies after reloading. A flag set in the URL or the build cannot be switched off here.';
  host.appendChild(note);
  const initial = new Map(PERF_FLAGS.map(f => [f.name, perfFlagSource(f.name) !== null]));
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'dbg-action';
  reload.textContent = 'Reload to apply';
  reload.hidden = true;
  reload.addEventListener('click', () => location.reload());
  for (const f of PERF_FLAGS) {
    const src = perfFlagSource(f.name),
      fixed = src === 'url' || src === 'env';
    const b = toggle(
      `dbg-flag-${f.name}`,
      f.name + (fixed ? ` (from ${src === 'url' ? 'URL' : 'build'})` : ''),
      f.desc,
      src !== null,
      b => {
        if (fixed) return; // set in the URL or the build
        const on = b.getAttribute('aria-checked') !== 'true';
        setPerfFlag(f.name, on);
        b.setAttribute('aria-checked', String(on));
        reload.hidden = PERF_FLAGS.every(g => (perfFlagSource(g.name) !== null) === initial.get(g.name));
      },
    );
    b.setAttribute('aria-disabled', String(fixed));
  }
  host.appendChild(reload);

  root.append(panel);
  document.body.appendChild(root);
  document.documentElement.style.setProperty('--lead', String(tune.leaderOpacity));
}
