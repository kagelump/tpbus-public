import { describe, expect, it, vi } from 'vitest';
import { FleetPathSync, type HitTarget, type PathRef, type RendererEvent, type TapEvent, type VehicleTrack } from '../src/renderer-api';
import { ScenePresenter } from '../src/renderer-host/scene-presenter';
import { FakeRenderer } from './fixtures/renderer/fake-renderer';
import { BASE_EPOCH_MS, emptyScene, offRouteTrack, taipeiCamera } from './fixtures/renderer/scenes';

describe('ScenePresenter over TPBusRenderer', () => {
  it('replays desired scene and paths cleanly across renderer recreation without replaying old camera commands', async () => {
    const r1 = new FakeRenderer();
    const presenter = new ScenePresenter({
      renderer: r1,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
    });
    await presenter.start();

    // Manual pan moves camera to a new checkpoint
    r1.simulateGesture('g1', ['center'], { center: [121.53, 25.05] });
    expect(presenter.currentCamera.center).toEqual([121.53, 25.05]);

    // Queue an animated command, then destroy/recreate renderer
    presenter.moveCamera({ zoom: 18 }, { source: 'selection', durationMs: 600 });

    const r2 = new FakeRenderer();
    await presenter.attachReplacement(r2);
    expect(presenter.currentGeneration).toBe(2);
    // Restored from compatible checkpoint (121.53, 25.05) instead of replaying old zoom=18 command
    expect(r2.actualCamera().center).toEqual([121.53, 25.05]);
    expect(r2.actualCamera().zoom).toBe(taipeiCamera.zoom);
    await presenter.dispose();
  });

  it('sends the context once per task, only when it changed, and before any command stamped with its epoch', async () => {
    const r = new FakeRenderer();
    const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    const sent: string[] = [];
    vi.spyOn(r, 'update').mockImplementation(tx => {
      sent.push(
        `update epoch=${tx.contextEpoch ?? '-'} context=${tx.replace.context ? (tx.replace.context.highlights?.length ?? 'same') : '-'}`,
      );
    });
    vi.spyOn(r, 'requestCamera').mockImplementation(cmd => {
      sent.push(`camera epoch=${cmd.contextEpoch}`);
    });
    const lane = (id: string) => ({
      id,
      kind: 'lane' as const,
      points: [
        [121.5, 25],
        [121.51, 25],
      ] as [number, number][],
    });

    // Several parts in one task: one transaction, when the task ends.
    presenter.updateContextPart({ highlights: [lane('a')] });
    presenter.updateContextPart({ callouts: [] });
    presenter.updateContextPart({ highlights: [lane('a'), lane('b')] });
    expect(sent).toEqual([]);
    await Promise.resolve();
    expect(sent).toEqual(['update epoch=- context=2']);

    // The same parts again, rebuilt as new objects: nothing is sent.
    presenter.updateContextPart({ highlights: [lane('a'), lane('b')] });
    await Promise.resolve();
    expect(sent).toHaveLength(1);

    // A camera command after a context change in the same task goes out after it, under the epoch it advanced to.
    presenter.updateContextPart({ highlights: [] }, true);
    presenter.moveCamera({ zoom: 17 }, { source: 'selection' });
    expect(sent.slice(1)).toEqual(['update epoch=2 context=0', 'camera epoch=2']);
    // An epoch advance with an unchanged context still reaches the renderer, without the context.
    presenter.updateContextPart({ highlights: [] }, true);
    await Promise.resolve();
    expect(sent.at(-1)).toBe('update epoch=3 context=-');
    await presenter.dispose();
  });

  // Step 3.2: a context part the host did not set again is never walked: the compare stops at the same object (sameData), so a change of
  // highlights or callouts costs nothing for the stops (every boarding side in the city on the inline fallback). A part set again as an
  // equal copy is compared, and not sent. Measured at 12k sides: at most one open place's sides per action with a stop catalog.
  it('never walks a context part that was not set again, and compares one set again as an equal copy', async () => {
    const r = new FakeRenderer();
    const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    // The parts each transaction carries (contract §19 C1: only those that changed).
    const sent: string[] = [];
    vi.spyOn(r, 'update').mockImplementation(tx => void sent.push(Object.keys(tx.replace.context ?? {}).join('+')));
    let reads = 0;
    const side = (n: number) => ({
      placeId: `p${n}`,
      locationId: `tpe:L${n}`,
      coordinate: [121.5, 25] as [number, number],
      label: 'x',
      role: 'context' as const,
      weight: 1,
      selected: false,
    });
    const watched = <T extends object>(xs: T[]) =>
      new Proxy(xs, {
        get(target, key, recv) {
          if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, recv);
        },
      });
    presenter.updateContextPart({ stops: watched(Array.from({ length: 500 }, (_, n) => side(n))) });
    await Promise.resolve();
    expect(sent).toEqual(['stops']);
    reads = 0;
    const lane = { id: 'a', kind: 'lane' as const, points: [[121.5, 25] as const, [121.51, 25] as const] };
    presenter.updateContextPart({ highlights: [lane] });
    presenter.updateContextPart({ callouts: [] });
    await Promise.resolve();
    expect(sent).toEqual(['stops', 'highlights']);
    presenter.updateContextPart({ highlights: [{ ...lane }] }); // equal, rebuilt: compared, not sent
    await Promise.resolve();
    expect(sent).toEqual(['stops', 'highlights']);
    expect(reads).toBe(0);
    presenter.updateContextPart({ stops: Array.from({ length: 500 }, (_, n) => side(n)) });
    await Promise.resolve();
    expect(sent).toEqual(['stops', 'highlights']);
    expect(reads).toBe(500);
    await presenter.dispose();
  });

  // One atomic transaction per action. Tests from the pending list (tests/context-transactions.test.ts) that need no wire change.
  describe('one transaction per action', () => {
    const lane = (id: string) => ({
      id,
      kind: 'lane' as const,
      points: [
        [121.5, 25],
        [121.51, 25],
      ] as [number, number][],
    });
    async function started() {
      const r = new FakeRenderer();
      const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
      await presenter.start();
      const sent: string[] = [];
      vi.spyOn(r, 'update').mockImplementation(tx => {
        const parts = Object.keys(tx.replace).sort().join(',');
        sent.push(`update epoch=${tx.contextEpoch ?? '-'} ${parts || '-'}`);
      });
      vi.spyOn(r, 'requestCamera').mockImplementation(cmd => {
        sent.push(`camera epoch=${cmd.contextEpoch}`);
      });
      vi.spyOn(r, 'cancelCamera').mockImplementation(() => {
        sent.push('cancel');
      });
      return { r, presenter, sent };
    }

    it('puts the state parts and epoch advances of a route open into its context transaction, sent once when the task ends', async () => {
      const { presenter, sent } = await started();
      // As RendererMapHost.setRouteMode then setRoute: an epoch advance, the interaction policy, callouts, the basemap, then the route.
      presenter.advanceContextEpoch();
      presenter.updateInteraction({ ...emptyScene.interaction, pan: false });
      presenter.updateContextPart({ callouts: [] });
      presenter.updateBasemap({ ...emptyScene.basemap, landmarkPriority: 'subdued' });
      presenter.updateContextPart({ highlights: [lane('r')] }, true);
      expect(sent).toEqual([]);
      expect(presenter.contextEpoch).toBe(3);
      await Promise.resolve();
      expect(sent).toEqual(['update epoch=3 basemap,context,interaction']);
      // A state part with nothing pending goes at once, as before.
      presenter.updateBasemap({ ...emptyScene.basemap, landmarkPriority: 'normal' });
      expect(sent.at(-1)).toBe('update epoch=- basemap');
      // A state part equal to the pending one is not added again; one equal to what the renderer has is not sent.
      presenter.updateContextPart({ highlights: [] });
      presenter.updateBasemap({ ...emptyScene.basemap, landmarkPriority: 'normal' });
      await Promise.resolve();
      expect(sent.at(-1)).toBe('update epoch=- context');
      expect(sent).toHaveLength(3);
      await presenter.dispose();
    });

    it('rapid tap/close: batches the synchronous mutations into one transaction, never deferred past a camera command or a cancel', async () => {
      const { presenter, sent } = await started();
      presenter.updateContextPart({ callouts: [] }); // the renderer holds a context with every part
      await Promise.resolve();
      sent.length = 0;
      // Open and close in one task: the renderer gets the epoch the task ended at, and no context (it is back to what it holds).
      presenter.updateContextPart({ highlights: [lane('a')] }, true);
      presenter.updateContextPart({ highlights: [] }, true);
      await Promise.resolve();
      expect(sent).toEqual(['update epoch=3 -']);
      // Open, a viewport change, then a camera command: the open goes first, whole, under the epoch the command is stamped with.
      presenter.updateContextPart({ highlights: [lane('a')] }, true);
      presenter.updateViewport({ ...emptyScene.viewport, widthPt: 400 });
      presenter.moveCamera({ zoom: 17 }, { source: 'selection', durationMs: 300 });
      expect(sent.slice(1)).toEqual(['update epoch=4 context,viewport', 'camera epoch=4']);
      // A close and a cancel of that command: the close reaches the renderer before the cancel.
      presenter.updateContextPart({ highlights: [] }, true);
      presenter.updateInteraction({ ...emptyScene.interaction, pan: false });
      presenter.cancelActiveCamera();
      expect(sent.slice(3)).toEqual(['update epoch=5 context,interaction', 'cancel']);
      await Promise.resolve();
      expect(sent).toHaveLength(5);
      await presenter.dispose();
    });

    it('resends the epoch advance and every state part of a transaction the renderer rejected for a missing route shape', async () => {
      const { r, presenter, sent } = await started();
      // A route open: epoch advance, interaction, basemap and the context, one transaction.
      presenter.advanceContextEpoch();
      presenter.updateInteraction({ ...emptyScene.interaction, pan: false });
      presenter.updateBasemap({ ...emptyScene.basemap, landmarkPriority: 'subdued' });
      presenter.updateContextPart({ highlights: [lane('a')] }, true);
      await Promise.resolve();
      expect(sent).toEqual(['update epoch=3 basemap,context,interaction']);
      // The renderer rejects all of it (an OTA bundle's road shape it does not have) and changes nothing.
      (r as unknown as { emit: (e: RendererEvent) => void }).emit({
        kind: 'sceneRejected',
        generation: 1,
        revision: presenter.currentRevision,
        reason: 'missingRouteShape',
        recoverable: true,
        missingRouteShapes: ['tpe:R1:0'],
      });
      expect(sent.slice(1)).toEqual(['update epoch=3 basemap,context,interaction,location,profile,signals,viewport']);
      // The parts are the desired ones, and a camera command after it carries the epoch the renderer now has.
      const updates = vi.mocked(r.update).mock.calls;
      const resent = updates.at(-1)![0];
      expect([resent.replace.interaction?.pan, resent.replace.basemap?.landmarkPriority]).toEqual([false, 'subdued']);
      presenter.moveCamera({ zoom: 17 }, { source: 'selection' });
      expect(sent.at(-1)).toBe('camera epoch=3');
      await presenter.dispose();
    });

    it('sends a fleet update after the pending context transaction, not inside it', async () => {
      const { presenter, sent } = await started();
      presenter.updateContextPart({ highlights: [lane('a')] }, true);
      presenter.updateFleet([]);
      expect(sent).toEqual(['update epoch=2 context', 'update epoch=- fleet']);
      await presenter.dispose();
    });

    it('renderer replay (resume) sends the current channels whole, at the current epoch, once', async () => {
      const { r, presenter, sent } = await started();
      const resume = vi.spyOn(r, 'resume');
      presenter.updateContextPart({ highlights: [lane('a')] }, true);
      presenter.updateBasemap({ ...emptyScene.basemap, landmarkPriority: 'subdued' });
      await presenter.resume();
      const snapshot = resume.mock.calls[0]![0].snapshot;
      expect([snapshot.contextEpoch, snapshot.context.highlights.map(h => h.id), snapshot.basemap.landmarkPriority]).toEqual([
        2,
        ['a'],
        'subdued',
      ]);
      // The snapshot carried everything: nothing is left to send.
      await Promise.resolve();
      expect(sent).toEqual([]);
      await presenter.dispose();
    });
  });

  it('does not resend a state part equal to the one the renderer has (the sheet sets the profile on every frame)', async () => {
    const r = new FakeRenderer();
    const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    const sent: string[] = [];
    vi.spyOn(r, 'update').mockImplementation(tx => {
      sent.push(Object.keys(tx.replace).join('+'));
    });
    const profile = { ...emptyScene.profile };
    for (let i = 0; i < 30; i++) presenter.updateProfile({ ...profile });
    expect(sent).toEqual([]);
    presenter.updateProfile({ ...profile, visibility: 'obscured' });
    presenter.updateProfile({ ...profile, visibility: 'obscured' });
    presenter.updateInteraction({ ...emptyScene.interaction });
    expect(sent).toEqual(['profile']);
  });

  it('auto-resyncs missing paths when backend rejects a fleet transaction', async () => {
    const r = new FakeRenderer({ maxCachedPaths: 2 });
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
    });
    await presenter.start();

    const geom0 = {
      points: [
        [121.51, 25.04],
        [121.52, 25.04],
      ] as const,
      cumulativeMetres: [0, 100] as const,
    };
    const geom1 = {
      points: [
        [121.52, 25.04],
        [121.53, 25.04],
      ] as const,
      cumulativeMetres: [0, 100] as const,
    };
    const geom2 = {
      points: [
        [121.53, 25.04],
        [121.54, 25.04],
      ] as const,
      cumulativeMetres: [0, 100] as const,
    };
    const ref0 = presenter.pathRefFor('tpe:R0:0', geom0);
    const ref1 = presenter.pathRefFor('tpe:R1:0', geom1);
    const ref2 = presenter.pathRefFor('tpe:R2:0', geom2);

    const makeTr = (id: `tpe:${string}`, ref: typeof ref0) => ({
      id,
      label: '307',
      role: 'context' as const,
      validUntilEpochMs: BASE_EPOCH_MS + 90_000,
      correction: 'continuous' as const,
      pathRef: ref,
      knots: [{ atEpochMs: BASE_EPOCH_MS, distanceMetres: 10, speedMetresPerSecond: 6 }],
    });

    // Deliver ref0, then replace tracks with ref1 & ref2 so ref0 is evicted from the 2-slot cache
    presenter.updateFleet([makeTr('tpe:b0', ref0)]);
    presenter.updateFleet([makeTr('tpe:b1', ref1), makeTr('tpe:b2', ref2)]);
    expect(r.cachedPathIds()).not.toContain(ref0.id);

    // Now send a track referencing evicted ref0: backend rejects missingPath -> presenter auto-resyncs!
    presenter.updateFleet([makeTr('tpe:b0', ref0)]);
    expect(r.cachedPathIds()).toContain(ref0.id);
    expect(r.activeVehicles().map(v => v.id)).toEqual(['tpe:b0']);
    await presenter.dispose();
  });

  const shape = (lon: number) => ({
    points: [
      [lon, 25.04],
      [lon + 0.01, 25.04],
    ] as const,
    cumulativeMetres: [0, 1000] as const,
  });
  const routeTrack = (id: `tpe:${string}`, pathRef: PathRef, at = BASE_EPOCH_MS): VehicleTrack => ({
    id,
    label: '52',
    role: 'context',
    validUntilEpochMs: at + 90_000,
    correction: 'continuous',
    pathRef,
    knots: [{ atEpochMs: at, distanceMetres: 10, speedMetresPerSecond: 6 }],
  });

  it('keeps one stable path per shape across hundreds of fleet updates and sends its geometry once', async () => {
    const r = new FakeRenderer({ maxCachedPaths: 160 });
    const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    const sent: number[] = [];
    const update = r.update.bind(r);
    r.update = tx => {
      sent.push(tx.replace.fleet?.paths?.length ?? 0);
      update(tx);
    };
    const ids = new Set<string>();
    for (let n = 0; n < 300; n++) {
      // Forty buses on one shape, each update building fresh coordinate arrays (as the host does), plus a second shape.
      const tracks = Array.from({ length: 40 }, (_, i) =>
        routeTrack(
          `tpe:b${i}`,
          presenter.pathRefFor('tpe:R52:0@1', () => shape(121.5)),
        ),
      );
      tracks.push(routeTrack('tpe:x', presenter.pathRefFor('tpe:R20:1@1', shape(121.6))));
      for (const t of tracks) if ('pathRef' in t) ids.add(t.pathRef.id);
      presenter.updateFleet(tracks);
    }
    expect(ids.size).toBe(2);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(2);
    expect(sent.filter(x => x > 0)).toHaveLength(1);
    expect(r.cachedPathIds()).toHaveLength(2);
    expect(r.activeVehicles()).toHaveLength(41);
    // A changed shape (new version) mints a new immutable ID.
    const changed = presenter.pathRefFor('tpe:R52:0@2', shape(121.505));
    expect(ids.has(changed.id)).toBe(false);
    await presenter.dispose();
  });

  it('bounds retained shapes while pinning those the current fleet uses', () => {
    const sync = new FleetPathSync(1, { maxShapes: 8 });
    let live: VehicleTrack[] = [];
    for (let n = 0; n < 50; n++) {
      // Each round: two shapes kept in use for the whole run, plus one new shape.
      live = [
        routeTrack('tpe:keep0', sync.refFor('keep:0', shape(121.4))),
        routeTrack('tpe:keep1', sync.refFor('keep:1', shape(121.41))),
        routeTrack('tpe:new', sync.refFor(`new:${n}`, shape(121.5 + n / 1000))),
      ];
      sync.prepare(live);
      expect(sync.retainedShapeCount).toBeLessThanOrEqual(8);
    }
    // The pinned shapes survived every eviction, so their refs are unchanged.
    expect(sync.refFor('keep:0', shape(121.4))).toEqual((live[0] as Extract<VehicleTrack, { pathRef: PathRef }>).pathRef);
  });

  it('re-mints a live fleet for a replacement renderer and replays every path atomically', async () => {
    const r1 = new FakeRenderer();
    const presenter = new ScenePresenter({ renderer: r1, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    presenter.updateFleet([
      routeTrack('tpe:b1', presenter.pathRefFor('tpe:R52:0@1', shape(121.5))),
      routeTrack('tpe:b2', presenter.pathRefFor('tpe:R52:0@1', shape(121.5))),
      routeTrack('tpe:b3', presenter.pathRefFor('tpe:R20:1@1', shape(121.6))),
    ]);
    expect(r1.activeVehicles()).toHaveLength(3);
    const oldEvents: string[] = [];
    r1.subscribe(e => oldEvents.push(e.kind));

    const r2 = new FakeRenderer();
    const events: RendererEvent[] = [];
    r2.subscribe(e => events.push(e));
    await presenter.attachReplacement(r2);
    // Initialised with the whole fleet: no missing-path rejection, every track on generation-2 refs.
    expect(events.some(e => e.kind === 'sceneRejected')).toBe(false);
    expect(r2.activeVehicles().map(v => v.id)).toEqual(['tpe:b1', 'tpe:b2', 'tpe:b3']);
    for (const t of presenter.currentScene.fleet.tracks) if ('pathRef' in t) expect(t.pathRef.generation).toBe(2);
    expect(r2.cachedPathIds()).toHaveLength(2);
    // The next update from a host still holding generation-1 knowledge works: the shape key re-mints the same generation-2 ref.
    presenter.updateFleet([routeTrack('tpe:b1', presenter.pathRefFor('tpe:R52:0@1', shape(121.5)))]);
    expect(events.at(-1)).toMatchObject({ kind: 'sceneApplied', generation: 2 });
    await presenter.dispose();
  });

  it('passes a long press on, with the stop under it when there is one, and ignores an old generation', async () => {
    let touched = 0;
    const r = new FakeRenderer();
    const presses: unknown[] = [];
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: {
        ...emptyScene,
        context: {
          ...emptyScene.context,
          stops: [{ placeId: 'p1', locationId: 'l1', coordinate: [121.5171, 25.0478], label: 'Xinyi', role: 'relevant' }],
        },
      },
      callbacks: { onLongPress: (c, pt, stop) => presses.push([c, pt, stop]), onTouched: () => touched++ },
    });
    await presenter.start();
    const press = (generation: number, candidates: TapEvent['candidates']) =>
      r['emit']({ kind: 'longPress', generation, contextEpoch: 1, coordinate: [121.5, 25.04], point: { x: 10, y: 20 }, candidates });
    press(1, [
      { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 3 },
      { kind: 'map', coordinate: [121.5, 25.04] },
    ]);
    press(1, [{ kind: 'map', coordinate: [121.5, 25.04] }]);
    press(0, [{ kind: 'map', coordinate: [121.5, 25.04] }]);
    expect(presses).toEqual([
      [[121.5, 25.04], { x: 10, y: 20 }, { placeId: 'p1', locationId: 'l1' }],
      [[121.5, 25.04], { x: 10, y: 20 }, null],
    ]);
    // A touch on the map is told whatever it hits: a native map keeps it from the page.
    expect(touched).toBe(2);
    r['emit']({
      kind: 'tap',
      interactionId: 't',
      generation: 1,
      sceneRevision: 0,
      contextEpoch: 1,
      coordinate: [121.5, 25.04],
      candidates: [],
    });
    r['emit']({
      kind: 'cameraGestureStarted',
      generation: 1,
      contextEpoch: 1,
      gestureId: 'g1',
      axes: ['center'],
      checkpoint: { contextEpoch: 1, axes: taipeiCamera },
    });
    expect(touched).toBe(4);
  });

  it('does not let a vehicle nobody acts on swallow a tap on the stop beneath it', async () => {
    const r = new FakeRenderer();
    const stopTaps: string[] = [];
    const empty: number[] = [];
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: {
        ...emptyScene,
        context: {
          ...emptyScene.context,
          stops: [{ placeId: 'p1', locationId: 'l1', coordinate: [121.5171, 25.0478], label: 'Xinyi', role: 'relevant' }],
        },
      },
      callbacks: { onStopTap: (_p, l) => stopTaps.push(l), onEmptyMapTap: () => empty.push(1) },
    });
    await presenter.start();
    presenter.updateFleet([{ ...offRouteTrack('tpe:bus-over'), pointPosition: { coordinate: [121.5171, 25.0478] } }]);
    const tap = (candidates: TapEvent['candidates']) =>
      r['emit']({
        kind: 'tap',
        interactionId: 't',
        generation: 1,
        sceneRevision: 1,
        contextEpoch: 1,
        coordinate: [121.5171, 25.0478],
        candidates,
      });
    tap([
      { kind: 'vehicle', id: 'tpe:bus-over', screenDistancePt: 2 },
      { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 5 },
      { kind: 'map', coordinate: [121.5171, 25.0478] },
    ]);
    expect(stopTaps).toEqual(['l1']);
    // Vehicle-only tap with no vehicle action: the bare map handles it.
    tap([
      { kind: 'vehicle', id: 'tpe:bus-over', screenDistancePt: 2 },
      { kind: 'map', coordinate: [121.5171, 25.0478] },
    ]);
    expect(empty).toEqual([1]);
    // With a vehicle action registered (future: open route view), the stop still wins where they overlap; a bus alone is the bus.
    const vehicleTaps: string[] = [];
    presenter.setCallbacks({ onVehicleTap: id => vehicleTaps.push(id) });
    tap([
      { kind: 'vehicle', id: 'tpe:bus-over', screenDistancePt: 2 },
      { kind: 'stop', placeId: 'p1', locationId: 'l1', screenDistancePt: 5 },
    ]);
    expect(stopTaps).toEqual(['l1', 'l1']);
    tap([
      { kind: 'vehicle', id: 'tpe:bus-over', screenDistancePt: 2 },
      { kind: 'map', coordinate: [121.5171, 25.0478] },
    ]);
    expect(vehicleTaps).toEqual(['tpe:bus-over']);
    await presenter.dispose();
  });

  it('acts on a callout tap through its target and reports framing watches', async () => {
    const r = new FakeRenderer();
    const routeTaps: string[] = [];
    const watchChanges: string[] = [];
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
      callbacks: {
        onRouteStopTap: (routeId, _d, occurrence, locationId, viaCallout) =>
          routeTaps.push(`${routeId}#${occurrence}@${locationId}${viaCallout ? ' (callout)' : ''}`),
        onFramingWatchChanged: w => watchChanges.push(`${w.id}:${w.inside}`),
      },
    });
    await presenter.start();
    presenter.updateContextPart({
      callouts: [
        {
          id: 'route-stop:12',
          kind: 'routeStop',
          anchor: [121.5175, 25.048],
          text: 'Xinyi & Dunhua',
          emphasis: 'selected',
          priority: 50,
          leader: false,
          target: { kind: 'routeStop', routeId: 'tpe:R52', direction: 0, occurrence: 12, locationId: 'l12' },
        },
      ],
    });
    r['emit']({
      kind: 'tap',
      interactionId: 't',
      generation: 1,
      sceneRevision: 1,
      contextEpoch: 1,
      coordinate: [121.5175, 25.048],
      candidates: [{ kind: 'callout', id: 'route-stop:12', screenDistancePt: 0 }],
    });
    expect(routeTaps).toEqual(['tpe:R52#12@l12 (callout)']); // the host resolves a pill's tap to the visit it is drawn for

    presenter.updateWatches([{ id: 'far', target: { kind: 'point', coordinate: [121.7, 25.2] }, marginPt: 16 }]);
    presenter.moveCamera({ zoom: 16 }, { source: 'selection' });
    expect(presenter.watchInside('far')).toBe(false);
    expect(presenter.visibleBounds).not.toBeNull();
    presenter.moveCamera({ center: [121.7, 25.2] }, { source: 'selection' });
    expect(presenter.watchInside('far')).toBe(true);
    expect(watchChanges).toEqual(['far:false', 'far:true']);
    await presenter.dispose();
  });

  it('sends the MRT layer state only to a renderer that switches it, once per change', async () => {
    const plain = new FakeRenderer();
    const p1 = new ScenePresenter({ renderer: plain, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await p1.start();
    const sentPlain = vi.spyOn(plain, 'update');
    p1.updateMetro({ visible: true });
    expect(sentPlain).not.toHaveBeenCalled();
    await p1.dispose();

    const r = new FakeRenderer();
    const init = r.initialize.bind(r);
    vi.spyOn(r, 'initialize').mockImplementation(async c => ({ ...(await init(c)), metroLayer: true }));
    const presenter = new ScenePresenter({ renderer: r, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await presenter.start();
    const sent = vi.spyOn(r, 'update');
    presenter.updateMetro({ visible: true });
    presenter.updateMetro({ visible: true }); // unchanged: not sent again
    presenter.updateMetro({ visible: true, dim: true });
    presenter.updateMetro({ visible: false });
    expect(sent.mock.calls.map(c => c[0].replace.metro)).toEqual([{ visible: true }, { visible: true, dim: true }, { visible: false }]);
    await presenter.dispose();
  });

  it('sends the bike layer only to a renderer that draws it, and routes a station tap to its handler', async () => {
    const plain = new FakeRenderer();
    const p1 = new ScenePresenter({ renderer: plain, generation: 1, initialCamera: taipeiCamera, initialScene: emptyScene });
    await p1.start();
    const sentPlain = vi.spyOn(plain, 'update');
    p1.updateBikes({ bikes: { visible: true } });
    expect(sentPlain).not.toHaveBeenCalled();
    await p1.dispose();

    const r = new FakeRenderer();
    const init = r.initialize.bind(r);
    vi.spyOn(r, 'initialize').mockImplementation(async c => ({ ...(await init(c)), bikeStations: true }));
    const onBikeStationTap = vi.fn();
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
      callbacks: { onBikeStationTap },
    });
    await presenter.start();
    const sent = vi.spyOn(r, 'update');
    presenter.updateBikes({ bikes: { visible: true } });
    presenter.updateBikes({ bikes: { visible: true } }); // unchanged: not sent again
    presenter.updateBikes({ bikes: { visible: true, selectedId: 'TPE1' } });
    expect(sent.mock.calls.map(c => c[0].replace.bikes)).toEqual([{ visible: true }, { visible: true, selectedId: 'TPE1' }]);
    presenter.updateBikes({ bikeCounts: { ids: ['TPE1'], n: [3], tone: [0] } }); // this renderer draws no counts
    expect(sent).toHaveBeenCalledTimes(2);

    const tap: TapEvent = {
      kind: 'tap',
      interactionId: 't1',
      generation: 1,
      sceneRevision: 2,
      contextEpoch: emptyScene.contextEpoch,
      coordinate: [121.5, 25],
      candidates: [
        { kind: 'bikeStation', id: 'TPE1', screenDistancePt: 3 },
        { kind: 'map', coordinate: [121.5, 25] },
      ],
    };
    (r as unknown as { emit(e: RendererEvent): void }).emit(tap);
    expect(onBikeStationTap).toHaveBeenCalledWith('TPE1');
    await presenter.dispose();
  });
  it('finds MRT stations at a tap from the page (§21): on the disc a station beats the bare map, and a dimmed layer takes no taps', async () => {
    const r = new FakeRenderer();
    const init = r.initialize.bind(r);
    vi.spyOn(r, 'initialize').mockImplementation(async c => ({ ...(await init(c)), metroLayer: true }));
    const onMetroStationTap = vi.fn();
    const metroHitsAt = vi.fn((): HitTarget[] => [{ kind: 'metroStation', id: 'A1', screenDistancePt: 4 }]);
    const presenter = new ScenePresenter({
      renderer: r,
      generation: 1,
      initialCamera: taipeiCamera,
      initialScene: emptyScene,
      callbacks: { onMetroStationTap, metroHitsAt },
    });
    await presenter.start();
    presenter.updateMetro({ visible: true });
    let n = 0;
    const tap = (): TapEvent => ({
      kind: 'tap',
      interactionId: `m${++n}`,
      generation: 1,
      sceneRevision: 2,
      contextEpoch: emptyScene.contextEpoch,
      coordinate: [121.517, 25.046],
      candidates: [{ kind: 'map', coordinate: [121.517, 25.046] }],
    });
    (r as unknown as { emit(e: RendererEvent): void }).emit(tap());
    expect(metroHitsAt).toHaveBeenCalledWith([121.517, 25.046]);
    expect(onMetroStationTap).toHaveBeenCalledWith('A1');
    presenter.updateMetro({ visible: true, dim: true });
    (r as unknown as { emit(e: RendererEvent): void }).emit(tap());
    expect(onMetroStationTap).toHaveBeenCalledTimes(1);
    await presenter.dispose();
  });
});
