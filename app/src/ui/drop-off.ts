// The stop view's body at a drop-off-only stop (core/drop-off): nobody can board here, which buses set riders down here, and a
// button to the nearest stop with a bus to board. Pure state -> HTML.
import { distanceText, dropOffRoutes, dropOffTag, nearestBoardingPlace, type DropOffRoute } from '../core/drop-off';
import { nameFor, tr, type Lang } from '../core/i18n';
import type { Id, Place, StaticIndex } from '../core/types';
import { esc } from './cards';

export interface DropOffNotice {
  routes: readonly DropOffRoute[];
  nearest: { place: Pick<Place, 'id' | 'name' | 'nameEn'>; distM: number } | null;
  lang: Lang;
}

export function dropOffNoticeHtml({ routes, nearest, lang }: DropOffNotice): string {
  const head = `<p class="dropoff-head"><span class="dropoff-tag">${esc(dropOffTag(lang))}</span> ${esc(
    tr(lang, '公車在這裡只讓乘客下車，無法在此上車。', 'Buses only let riders off here. You can’t board here.'),
  )}</p>`;
  const list = routes.length
    ? `<p class="dropoff-routes">${esc(tr(lang, '在此下車：', 'Drops off here: '))}${routes
        .map(r => esc(r.toward ? tr(lang, `${r.name} 往${r.toward}`, `${r.name} to ${r.toward}`) : r.name))
        .join(tr(lang, '、', ', '))}</p>`
    : '';
  const go = nearest
    ? `<button type="button" class="dropoff-nearest" data-board-place="${esc(nearest.place.id)}">${esc(
        tr(lang, '最近的上車站：', 'Nearest stop to board: '),
      )}<strong>${esc(nameFor(lang, nearest.place.name, nearest.place.nameEn))}</strong> <span class="dropoff-dist">${esc(
        distanceText(nearest.distM, lang),
      )}</span></button>`
    : '';
  return `<div class="dropoff">${head}${list}${go}</div>`;
}

/** The notice for side `locationId` of the drop-off-only `place`: its routes from `index`, the nearest of `mapPlaces` to board at. */
export const dropOffNotice = (index: StaticIndex, mapPlaces: readonly Place[], place: Place, locationId: Id, lang: Lang): string =>
  dropOffNoticeHtml({ routes: dropOffRoutes(index, [locationId], lang), nearest: nearestBoardingPlace(mapPlaces, place), lang });
