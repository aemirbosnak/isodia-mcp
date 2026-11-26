import PF from 'pathfinding';
import { anchorRegion, anchorTile, REGION_CORNER_RADIUS_TILES, regionBox } from './anchors';
import { textBoxSpan } from './text';
import type { Connector, ConnectorAnchor, Coords, Rectangle, TextBox, View } from './types';

const DEFAULT_TEXT_SIZE = 0.6;

/** Tiles a text box lies on: from its tile along +x, or along -y when it runs the other way. */
export function textTiles(text: TextBox): Coords[] {
  const count = Math.max(1, Math.ceil(textBoxSpan(text.content, text.fontSize ?? DEFAULT_TEXT_SIZE) + 1));
  return Array.from({ length: count }, (_, step) =>
    text.orientation === 'Y' ? { x: text.tile.x, y: text.tile.y - step } : { x: text.tile.x + step, y: text.tile.y }
  );
}

/** Tiles the search area extends beyond the anchors, so a route can step around its ends. */
const SEARCH_OFFSET = 1;

/** Wider boxes tried in turn when obstacles wall a route off, before it crosses them. */
const DETOUR_OFFSETS = [SEARCH_OFFSET, 3, 6];

export interface ConnectorPath {
  /** Corner of the search area with the highest x and y; path tiles are counted from here. */
  origin: Coords;
  /** Search area size in tiles. */
  size: { width: number; height: number };
  /** Path tiles relative to `origin`, counted toward lower x and lower y. */
  tiles: Coords[];
}

/**
 * The tiles a connector runs through: A* with diagonal moves inside the anchors' bounding box
 * grown by one tile, one segment per consecutive anchor pair. A route steps around text and
 * items other than its own ends, widening the box when it must; only a connector that cannot
 * get around them at all crosses them on the open grid.
 */
export function connectorPath(connector: Connector, view: View): ConnectorPath {
  if (connector.anchors.length < 2) {
    throw new Error(`Connector "${connector.id}" needs at least two anchors.`);
  }
  const positions = connector.anchors.map((anchor) => anchorTile(anchor, view));
  const obstacles = [...view.items.map((item) => item.tile), ...(view.textBoxes ?? []).flatMap(textTiles)];
  for (const offset of DETOUR_OFFSETS) {
    const path = route(positions, obstacles, offset);
    if (path) return path;
  }
  return route(positions, [], SEARCH_OFFSET)!;
}

/** The visible stroke, trimmed to the same rounded outline the region renderer draws. */
export function connectorStroke(connector: Connector, view: View, path = connectorPath(connector, view), visited = new Set<string>()): {
  points: Coords[];
  ports: { region: string; tile: Coords }[];
} {
  if (visited.has(connector.id)) throw new Error(`Connector "${connector.id}" has cyclic border references.`);
  const seen = new Set(visited).add(connector.id);
  let points = path.tiles.map((tile) => ({ x: path.origin.x - tile.x, y: path.origin.y - tile.y }));
  const ports: { region: string; tile: Coords }[] = [];
  if (points.length === 0) return { points, ports };
  const source = anchorRegion(connector.anchors[0], view);
  const target = anchorRegion(connector.anchors.at(-1)!, view);
  if (source) {
    const referenced = referencedBorder(connector.anchors[0], view, seen);
    points = referenced ? [referenced, ...points.slice(1)] : trimRegionStart(points, source);
    ports.push({ region: source.id, tile: points[0] });
  }
  if (target) {
    const referenced = referencedBorder(connector.anchors.at(-1)!, view, seen);
    points = referenced ? [...points.slice(0, -1), referenced] : trimRegionStart([...points].reverse(), target).reverse();
    ports.push({ region: target.id, tile: points.at(-1)! });
  }
  return { points, ports };
}

function referencedBorder(anchor: ConnectorAnchor, view: View, visited: Set<string>): Coords | undefined {
  if (anchor.ref.anchor === undefined) return undefined;
  const owner = view.connectors?.find((connector) => connector.anchors.some((entry) => entry.id === anchor.ref.anchor));
  if (!owner) return undefined;
  if (owner.anchors[0].id === anchor.ref.anchor) return connectorStroke(owner, view, undefined, visited).points[0];
  if (owner.anchors.at(-1)!.id === anchor.ref.anchor) return connectorStroke(owner, view, undefined, visited).points.at(-1);
  return undefined;
}

function insideRegion(point: Coords, region: Rectangle): boolean {
  const box = regionBox(region);
  const radius = REGION_CORNER_RADIUS_TILES;
  const dx = Math.abs(point.x - (box.lowX + box.highX) / 2) - (box.highX - box.lowX + 1) / 2 + radius;
  const dy = Math.abs(point.y - (box.lowY + box.highY) / 2) - (box.highY - box.lowY + 1) / 2 + radius;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) <= radius;
}

function borderBetween(inside: Coords, outside: Coords, region: Rectangle): Coords {
  let low = 0;
  let high = 1;
  const at = (t: number): Coords => ({ x: inside.x + (outside.x - inside.x) * t, y: inside.y + (outside.y - inside.y) * t });
  for (let step = 0; step < 40; step++) {
    const mid = (low + high) / 2;
    if (insideRegion(at(mid), region)) low = mid;
    else high = mid;
  }
  return at((low + high) / 2);
}

function trimRegionStart(points: Coords[], region: Rectangle): Coords[] {
  const outside = points.findIndex((point) => !insideRegion(point, region));
  if (outside === 0) return points;
  if (outside > 0) {
    return [borderBetween(points[outside - 1], points[outside], region), ...points.slice(outside)];
  }
  // A connection to an item inside its own region still starts on the region's outline.
  const centre = { x: (region.from.x + region.to.x) / 2, y: (region.from.y + region.to.y) / 2 };
  let dx = points[0].x - centre.x;
  let dy = points[0].y - centre.y;
  if (dx === 0 && dy === 0) {
    dx = (points[1]?.x ?? centre.x + 1) - centre.x;
    dy = (points[1]?.y ?? centre.y) - centre.y;
    if (dx === 0 && dy === 0) dx = 1;
  }
  const distance = (Math.abs(region.to.x - region.from.x) + Math.abs(region.to.y - region.from.y) + 3) / Math.max(Math.abs(dx), Math.abs(dy));
  const far = { x: centre.x + dx * distance, y: centre.y + dy * distance };
  return [borderBetween(centre, far, region), ...points];
}

/** One route within the anchors' box grown by `offset`, or null when obstacles wall a segment off. */
function route(positions: Coords[], obstacles: Coords[], offset: number): ConnectorPath | null {
  const xs = positions.map((position) => position.x);
  const ys = positions.map((position) => position.y);
  const origin = { x: Math.max(...xs) + offset, y: Math.max(...ys) + offset };
  const size = {
    width: origin.x - (Math.min(...xs) - offset) + 1,
    height: origin.y - (Math.min(...ys) - offset) + 1
  };
  const local = positions.map((position) => ({ x: origin.x - position.x, y: origin.y - position.y }));
  const ends = new Set(local.map((tile) => `${tile.x},${tile.y}`));
  const blocked = obstacles
    .map((tile) => ({ x: origin.x - tile.x, y: origin.y - tile.y }))
    .filter((tile) => tile.x >= 0 && tile.y >= 0 && tile.x < size.width && tile.y < size.height)
    .filter((tile) => !ends.has(`${tile.x},${tile.y}`));
  const finder = new PF.AStarFinder({
    heuristic: PF.Heuristic.manhattan,
    diagonalMovement: PF.DiagonalMovement.Always
  });
  const tiles: Coords[] = [];
  for (let index = 1; index < local.length; index++) {
    const from = local[index - 1];
    const to = local[index];
    // The finder marks the grid it searches, so each search gets a fresh one.
    const grid = new PF.Grid(size.width, size.height);
    for (const tile of blocked) grid.setWalkableAt(tile.x, tile.y, false);
    const segment = finder.findPath(from.x, from.y, to.x, to.y, grid);
    if (segment.length === 0) return null;
    for (const [x, y] of segment) tiles.push({ x, y });
  }
  return { origin, size, tiles };
}
