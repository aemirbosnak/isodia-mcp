import type { ConnectorAnchor, Coords, Rectangle, View } from './types';

/** Radius of the region's rounded ground-plane corners, in tiles. */
export const REGION_CORNER_RADIUS_TILES = 0.22;

/** A region's extent with its corners in order, whichever way it was drawn. */
export function regionBox(region: Rectangle): { lowX: number; highX: number; lowY: number; highY: number } {
  return {
    lowX: Math.min(region.from.x, region.to.x),
    highX: Math.max(region.from.x, region.to.x),
    lowY: Math.min(region.from.y, region.to.y),
    highY: Math.max(region.from.y, region.to.y)
  };
}

function regionIn(view: View, id: string): Rectangle {
  const region = view.rectangles?.find((region) => region.id === id);
  if (!region) throw new Error(`Missing region "${id}".`);
  return region;
}

function regionCenter(region: Rectangle): Coords {
  return { x: (region.from.x + region.to.x) / 2, y: (region.from.y + region.to.y) / 2 };
}

function referencedAnchor(view: View, id: string): ConnectorAnchor {
  const anchor = view.connectors?.flatMap((connector) => connector.anchors).find((anchor) => anchor.id === id);
  if (!anchor) throw new Error(`Missing anchor "${id}".`);
  return anchor;
}

/** Resolve a reference; region centres guide border selection without mutually recursing. */
function resolve(anchor: ConnectorAnchor, view: View, visited: Set<string>, centres: boolean): Coords {
  if (visited.has(anchor.id)) throw new Error(`Anchor "${anchor.id}" is part of a reference cycle.`);
  const seen = new Set(visited).add(anchor.id);
  const ref = anchor.ref;
  if (ref.item !== undefined) {
    const item = view.items.find((item) => item.id === ref.item);
    if (!item) throw new Error(`Anchor "${anchor.id}" references missing item "${ref.item}".`);
    return item.tile;
  }
  if (ref.tile) return ref.tile;
  if (ref.anchor !== undefined) return resolve(referencedAnchor(view, ref.anchor), view, seen, centres);
  if (ref.region !== undefined) {
    const region = regionIn(view, ref.region);
    const centre = regionCenter(region);
    if (centres) return centre;
    const connector = view.connectors?.find((connector) => connector.anchors.some((entry) => entry.id === anchor.id));
    const index = connector?.anchors.findIndex((entry) => entry.id === anchor.id) ?? -1;
    const last = index === (connector?.anchors.length ?? 0) - 1;
    const neighbour = connector?.anchors[index + (last ? -1 : 1)];
    const toward = neighbour ? resolve(neighbour, view, seen, true) : centre;
    let dx = toward.x - centre.x;
    const dy = toward.y - centre.y;
    // Coincident centres (including nested regions) still get deterministic, opposite ports.
    if (dx === 0 && dy === 0) dx = last ? -1 : 1;
    const box = regionBox(region);
    const scale = Math.min(
      dx === 0 ? Infinity : (box.highX - box.lowX) / 2 / Math.abs(dx),
      dy === 0 ? Infinity : (box.highY - box.lowY) / 2 / Math.abs(dy)
    );
    return {
      x: Math.max(box.lowX, Math.min(box.highX, Math.round(centre.x + dx * scale))),
      y: Math.max(box.lowY, Math.min(box.highY, Math.round(centre.y + dy * scale)))
    };
  }
  throw new Error(`Anchor "${anchor.id}" has no reference.`);
}

/** A region endpoint is recomputed from its current bounds each time the connector is drawn. */
export function anchorTile(anchor: ConnectorAnchor, view: View): Coords {
  return resolve(anchor, view, new Set(), false);
}

/** A branch referencing a region endpoint inherits that endpoint's border marker. */
export function anchorRegion(anchor: ConnectorAnchor, view: View, visited = new Set<string>()): Rectangle | undefined {
  if (visited.has(anchor.id)) throw new Error(`Anchor "${anchor.id}" is part of a reference cycle.`);
  if (anchor.ref.region !== undefined) return regionIn(view, anchor.ref.region);
  if (anchor.ref.anchor !== undefined) {
    return anchorRegion(referencedAnchor(view, anchor.ref.anchor), view, new Set(visited).add(anchor.id));
  }
  return undefined;
}
