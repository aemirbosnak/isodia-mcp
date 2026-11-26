import { expect, test } from 'bun:test';
import { anchorTile, regionBox } from '../src/core/anchors';
import { describeView } from '../src/core/describe';
import { connectionTargetAt, connectorTiles } from '../src/core/hit';
import { applyOperations, emptyModel } from '../src/core/model';
import { operationSchema, type Operation } from '../src/core/operations';
import { connectorStroke } from '../src/core/path';
import { renderViewSvg } from '../src/core/render';
import { parseModel } from '../src/core/schema';
import type { Connector, Model, View } from '../src/core/types';

const edit = (model: Model, operations: Operation[]): Model => applyOperations(model, undefined, operations).model;
const example = (): Model => edit(emptyModel('Regions'), [
  { op: 'add_item', name: 'Client', tile: { x: -4, y: 0 } },
  { op: 'add_item', name: 'Server', tile: { x: 10, y: 0 } },
  { op: 'add_region', from: { x: -2, y: -2 }, to: { x: 2, y: 2 } },
  { op: 'add_region', from: { x: 6, y: -2 }, to: { x: 8, y: 2 } }
]);
const ends = (view: View, index = 0) => {
  const connector = view.connectors![index];
  return [anchorTile(connector.anchors[0], view), anchorTile(connector.anchors.at(-1)!, view)];
};

test('items and regions connect in either direction, including colliding item/region ids', () => {
  const model = edit(example(), [
    { op: 'add_item', id: 'region', name: 'Same id', tile: { x: 12, y: 0 } },
    { op: 'connect', from: 'client', to: { region: 'region' }, label: 'HTTPS' },
    { op: 'connect', from: { region: 'region' }, to: 'server' },
    { op: 'connect', from: { region: 'region' }, to: { region: 'region-2' } },
    { op: 'connect', from: 'region', to: { region: 'region' } }
  ]);
  expect(parseModel(JSON.parse(JSON.stringify(model)))).toEqual(model);
  expect(ends(model.views[0], 0)).toEqual([{ x: -4, y: 0 }, { x: -2, y: 0 }]);
  expect(ends(model.views[0], 1)).toEqual([{ x: 2, y: 0 }, { x: 10, y: 0 }]);
  expect(ends(model.views[0], 2)).toEqual([{ x: 2, y: 0 }, { x: 6, y: 0 }]);
  expect(describeView(model, model.views[0]).connectors[2]).toMatchObject({
    from: 'region(region)', to: 'region(region-2)', fromRegion: 'region', toRegion: 'region-2'
  });
  expect(renderViewSvg(model, model.views[0]).svg).toContain('HTTPS');
});

test('border endpoints follow moves, resizes, reversed corners and the other endpoint', () => {
  const initial = edit(example(), [{ op: 'connect', from: { region: 'region' }, to: 'server' }]);
  const moved = edit(initial, [{ op: 'move_region', region: 'region', by: { x: 2, y: 3 } }]);
  expect(ends(moved.views[0])[0]).toEqual({ x: 4, y: 2 });
  const resized = edit(moved, [{ op: 'update_region', region: 'region', from: { x: 5, y: 4 }, to: { x: -1, y: -4 } }]);
  expect(ends(resized.views[0])[0]).toEqual({ x: 5, y: 0 });
  const opposite = edit(resized, [{ op: 'move_item', item: 'server', tile: { x: -10, y: 0 } }]);
  expect(ends(opposite.views[0])[0]).toEqual({ x: -1, y: 0 });
  expect(ends(initial.views[0])[0]).toEqual({ x: 2, y: 0 });
});

test('waypoints choose the departure border and branches follow a moving region anchor', () => {
  const model = edit(example(), [{
    op: 'connect', from: { region: 'region' }, to: 'server', via: [{ x: 0, y: 6 }]
  }]);
  const connector = model.views[0].connectors![0];
  model.views[0].connectors!.push({ id: 'branch', anchors: [
    { id: 'branch:0', ref: { anchor: connector.anchors[0].id } },
    { id: 'branch:1', ref: { item: 'client' } }
  ] });
  expect(ends(model.views[0])[0]).toEqual({ x: 0, y: 2 });
  expect(connectorTiles(connector, model.views[0])).toContainEqual({ x: 0, y: 6 });
  const moved = edit(model, [{ op: 'move_region', region: 'region', by: { x: 1, y: 1 } }]);
  expect(ends(moved.views[0], 1)[0]).toEqual(ends(moved.views[0])[0]);
  const tidied = edit(model, [{ op: 'auto_layout' }]);
  expect(tidied.views[0].connectors![0].anchors.some((anchor) => anchor.ref.tile)).toBe(false);
  expect(parseModel(tidied)).toBeDefined();
});

test('removing a region removes attached lines and their branches, preserving its items and unrelated lines', () => {
  const model = edit(example(), [
    { op: 'connect', from: { region: 'region' }, to: 'server' },
    { op: 'connect', from: 'client', to: 'server' }
  ]);
  const connector = model.views[0].connectors![0];
  model.views[0].connectors!.push({ id: 'branch', anchors: [
    { id: 'branch:0', ref: { anchor: connector.anchors[0].id } },
    { id: 'branch:1', ref: { item: 'server' } }
  ] });
  const removed = parseModel(edit(model, [{ op: 'remove_region', region: 'region' }]));
  expect(removed.views[0].connectors!.map((line) => line.id)).toEqual(['client-to-server']);
  expect(removed.views[0].items).toEqual(model.views[0].items);
});

test('unknown, cross-view, mixed and self-referencing region endpoints are refused', () => {
  expect(() => edit(example(), [{ op: 'connect', from: { region: 'missing' }, to: 'server' }])).toThrow(/Unknown region/);
  expect(() => edit(example(), [{ op: 'connect', from: { region: 'region' }, to: { region: 'region' } }])).toThrow(/itself/);
  const model = edit(example(), [{ op: 'connect', from: { region: 'region' }, to: 'server' }]);
  const line = model.views[0].connectors![0];
  line.anchors[0].ref = { region: 'missing' };
  expect(() => parseModel(model)).toThrow(/references region "missing"/);
  line.anchors[0].ref = { region: 'region', item: 'client' };
  expect(() => parseModel(model)).toThrow(/exactly one/);
  line.anchors[0].ref = { region: 'region' };
  model.views.push({ id: 'other', name: 'Other', items: [{ id: 'server', tile: { x: 0, y: 0 } }], connectors: [line] });
  expect(() => parseModel(model)).toThrow(/not in view "other"/);
  expect(operationSchema.parse({ op: 'connect', from: { region: 'region' }, to: 'Server' })).toMatchObject({ from: { region: 'region' } });
});

test('region ports stay finite for single-tile, line-shaped, nested and coincident regions', () => {
  for (const [from, to] of [
    [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    [{ x: 0, y: -2 }, { x: 0, y: 2 }],
    [{ x: -2, y: 0 }, { x: 2, y: 0 }],
    [{ x: -2, y: -2 }, { x: 2, y: 2 }]
  ]) {
    const model = edit(emptyModel('Degenerate'), [
      { op: 'add_region', from, to },
      { op: 'add_region', from: { x: -1, y: -1 }, to: { x: 1, y: 1 } },
      { op: 'connect', from: { region: 'region' }, to: { region: 'region-2' } }
    ]);
    const view = model.views[0];
    const port = ends(view)[0];
    const box = regionBox(view.rectangles![0]);
    expect(Number.isInteger(port.x) && Number.isInteger(port.y)).toBe(true);
    expect(port.x === box.lowX || port.x === box.highX || port.y === box.lowY || port.y === box.highY).toBe(true);
    expect(connectorTiles(view.connectors![0], view).length).toBeGreaterThan(0);
  }
});

test('connect hit testing prefers items, region titles and the smallest region, ignoring crossing lines', () => {
  const model = edit(example(), [
    { op: 'add_region', from: { x: -1, y: -1 }, to: { x: 1, y: 1 }, label: 'Inner' },
    { op: 'add_item', name: 'Inside', tile: { x: 0, y: 0 } },
    { op: 'connect', from: 'client', to: 'server' }
  ]);
  const view = model.views[0];
  expect(connectionTargetAt(view, { x: 0, y: 0 })).toEqual({ kind: 'item', id: 'inside' });
  expect(connectionTargetAt(view, { x: 1, y: -1 })).toEqual({ kind: 'region', id: 'region-3' });
  expect(connectionTargetAt(view, { x: 2, y: 1 })).toEqual({ kind: 'region', id: 'region' });
  const title = view.textBoxes!.find((text) => text.id === 'region-3-label')!;
  expect(connectionTargetAt(view, { x: title.tile.x + 1, y: title.tile.y })).toEqual({ kind: 'region', id: 'region-3' });
  expect(connectionTargetAt(view, { x: 30, y: 30 })).toBeNull();
});

test('a cyclic branch fails safely rather than recursing while resolving a region port', () => {
  const model = example();
  const connector: Connector = { id: 'cycle', anchors: [
    { id: 'cycle:0', ref: { region: 'region' } },
    { id: 'cycle:1', ref: { anchor: 'cycle:1' } }
  ] };
  model.views[0].connectors = [connector];
  expect(() => anchorTile(connector.anchors[0], model.views[0])).toThrow(/cycle/);
  expect(connectorTiles(connector, model.views[0])).toEqual([]);
});

test('visible lines stop on the outer outline, with round ports at each region endpoint', () => {
  const model = edit(example(), [{ op: 'connect', from: { region: 'region' }, to: { region: 'region-2' } }]);
  const view = model.views[0];
  const geometry = connectorStroke(view.connectors![0], view);
  expect(geometry.points[0].x).toBeCloseTo(2.5);
  expect(geometry.points.at(-1)!.x).toBeCloseTo(5.5);
  expect(geometry.points.every((point) => point.x >= 2.5 - 1e-8 && point.x <= 5.5 + 1e-8)).toBe(true);
  expect(geometry.ports.map((port) => port.region)).toEqual(['region', 'region-2']);
  const svg = renderViewSvg(model, view).svg;
  expect(svg.match(/<circle data-region-port=/g)).toHaveLength(2);
});

test('diagonal ports meet the rounded corner instead of the square bounding box', () => {
  const model = edit(example(), [
    { op: 'move_item', item: 'server', tile: { x: 10, y: 10 } },
    { op: 'connect', from: { region: 'region' }, to: 'server' }
  ]);
  const view = model.views[0];
  const { points } = connectorStroke(view.connectors![0], view);
  const corner = 2.5 - 0.22 + 0.22 / Math.sqrt(2);
  expect(points[0].x).toBeCloseTo(corner);
  expect(points[0].y).toBeCloseTo(corner);
});

test('a branch shares the exact displayed border point even when it leaves in the opposite direction', () => {
  const model = edit(example(), [{ op: 'connect', from: { region: 'region' }, to: 'server' }]);
  const view = model.views[0];
  view.connectors!.push({ id: 'opposite-branch', anchors: [
    { id: 'opposite-branch:0', ref: { anchor: view.connectors![0].anchors[0].id } },
    { id: 'opposite-branch:1', ref: { item: 'client' } }
  ] });
  expect(connectorStroke(view.connectors![1], view).points[0]).toEqual(connectorStroke(view.connectors![0], view).points[0]);
});

test('a connection to an item inside its region has a finite port on the outer border', () => {
  const model = edit(example(), [
    { op: 'add_item', name: 'Inside', tile: { x: 0, y: 0 } },
    { op: 'connect', from: { region: 'region' }, to: 'inside' }
  ]);
  const view = model.views[0];
  const geometry = connectorStroke(view.connectors![0], view);
  expect(geometry.points[0].x).toBeCloseTo(2.5);
  expect(geometry.points.at(-1)).toEqual({ x: 0, y: 0 });
  expect(geometry.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
});
