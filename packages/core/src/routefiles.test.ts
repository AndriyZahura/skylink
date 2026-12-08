import { describe, expect, it } from "vitest";
import type { Waypoint } from "./protocol.ts";
import { readRouteFile, toPlan, toWaypoints, TAKEOFF_ALT_M, type RouteImport } from "./routefiles.ts";

const HOME = { lat: -35.363261, lon: 149.165230 };
const ROUTE: Waypoint[] = [
  { lat: -35.3631, lon: 149.1655, alt_m: 15 },
  { lat: -35.36295, lon: 149.16612, alt_m: 22.5 },
  { lat: -35.3634, lon: 149.1661, alt_m: 40 },
];

function ok(r: RouteImport) {
  if (!r.ok) throw new Error(`expected ok, got error: ${r.error}`);
  return r;
}
function err(r: RouteImport) {
  if (r.ok) throw new Error("expected an error");
  return r.error;
}

// A .waypoints line: index, current, frame, command, p1-p4, lat, lon, alt, autocontinue.
const wpLine = (i: number, frame: number, cmd: number, lat: number, lon: number, alt: number) =>
  [i, 0, frame, cmd, 0, 0, 0, 0, lat, lon, alt, 1].join("\t");

describe("round trip: import → export → import gives the same route (spec §10)", () => {
  it(".plan", () => {
    const r = ok(readRouteFile(toPlan(ROUTE, HOME)));
    expect(r.format).toBe("plan");
    expect(r.points).toEqual(ROUTE);
  });
  it(".waypoints", () => {
    const r = ok(readRouteFile(toWaypoints(ROUTE, HOME)));
    expect(r.format).toBe("waypoints");
    expect(r.points).toEqual(ROUTE);
  });
});

describe("toPlan", () => {
  const plan = JSON.parse(toPlan(ROUTE, HOME));
  it("is a QGroundControl plan with home, lat first", () => {
    expect(plan.fileType).toBe("Plan");
    expect(plan.mission.plannedHomePosition).toEqual([HOME.lat, HOME.lon, 0]);
  });
  it("starts with a take off at the bridge's height, then one waypoint per point", () => {
    const items = plan.mission.items;
    expect(items).toHaveLength(4);
    expect(items[0].command).toBe(22);
    expect(items[0].params[6]).toBe(TAKEOFF_ALT_M);
    expect(items[1]).toMatchObject({ command: 16, frame: 3, type: "SimpleItem" });
    expect(items[1].params.slice(4)).toEqual([ROUTE[0].lat, ROUTE[0].lon, 15]);
  });
});

describe("toWaypoints", () => {
  const lines = toWaypoints(ROUTE, HOME).trim().split("\n");
  it("has the header, home on line 0, take off on line 1, then the points", () => {
    expect(lines[0]).toBe("QGC WPL 110");
    expect(lines).toHaveLength(1 + 1 + 1 + ROUTE.length);
    expect(lines[1].split("\t").slice(0, 4)).toEqual(["0", "1", "0", "16"]);
    expect(lines[2].split("\t")[3]).toBe("22");
    expect(lines[3].split("\t").slice(8, 11)).toEqual([String(ROUTE[0].lat), String(ROUTE[0].lon), "15"]);
  });
});

describe(".plan import", () => {
  const plan = (items: unknown[]) => JSON.stringify({ fileType: "Plan", mission: { items, plannedHomePosition: [0, 0, 0] } });
  const item = (command: number, frame: number, lat: number, lon: number, alt: number) =>
    ({ type: "SimpleItem", command, frame, params: [0, 0, 0, null, lat, lon, alt] });

  it("skips items that are not route points and says how many", () => {
    const r = ok(readRouteFile(plan([item(22, 3, 0, 0, 10), item(16, 3, -35.1, 149.1, 20), item(20, 2, 0, 0, 0)])));
    expect(r.points).toEqual([{ lat: -35.1, lon: 149.1, alt_m: 20 }]);
    expect(r.notes.join(" ")).toMatch(/Skipped 2 items that are not route points \(take off, RTL\)/);
  });
  it("skips a survey (ComplexItem)", () => {
    const r = ok(readRouteFile(plan([{ type: "ComplexItem", complexItemType: "survey" }, item(16, 3, -35.1, 149.1, 20)])));
    expect(r.points).toHaveLength(1);
    expect(r.notes.join(" ")).toMatch(/survey/);
  });
  it("keeps 'above home' heights from frame 6 too", () =>
    expect(ok(readRouteFile(plan([item(16, 6, -35.1, 149.1, 33)]))).points[0].alt_m).toBe(33));
  it("a sea-level height (frame 0) comes in empty, with a note", () => {
    const r = ok(readRouteFile(plan([item(16, 0, -35.1, 149.1, 600), item(16, 3, -35.2, 149.2, 20)])));
    expect(r.points.map((p) => p.alt_m)).toEqual([NaN, 20]);
    expect(r.notes.join(" ")).toMatch(/1 point had a height above sea level or terrain/);
  });
  it("a terrain height (frame 10) comes in empty", () =>
    expect(ok(readRouteFile(plan([item(16, 10, -35.1, 149.1, 30)]))).points[0].alt_m).toBeNaN());
  it("names the item with a bad position", () =>
    expect(err(readRouteFile(plan([item(16, 3, -35.1, 149.1, 20), item(16, 3, 95, 149.1, 20)])))).toBe(
      "Item 2: position is not a valid lat/lon."));
  it("0/0 is not a position", () =>
    expect(err(readRouteFile(plan([item(16, 3, 0, 0, 20)])))).toBe("Item 1: position is not a valid lat/lon."));
  it("broken JSON", () => expect(err(readRouteFile("{ not json"))).toBe("Not a valid .plan file (broken JSON)."));
  it("JSON that is not a plan", () =>
    expect(err(readRouteFile(JSON.stringify({ hello: 1 })))).toBe("Not a valid .plan file (no mission items)."));
});

describe(".waypoints import", () => {
  const file = (...lines: string[]) => ["QGC WPL 110", ...lines].join("\n");
  it("skips the home line without a note", () => {
    const r = ok(readRouteFile(file(wpLine(0, 0, 16, -35.36, 149.16, 584), wpLine(1, 3, 16, -35.1, 149.1, 20))));
    expect(r.points).toEqual([{ lat: -35.1, lon: 149.1, alt_m: 20 }]);
    expect(r.notes).toEqual([]);
  });
  it("reads Windows line endings, spaces instead of tabs and a last empty line", () => {
    const text = "QGC WPL 110\r\n" + "0 1 0 16 0 0 0 0 -35.36 149.16 584 1\r\n" + "1 0 3 16 0 0 0 0 -35.1 149.1 20 1\r\n\r\n";
    expect(ok(readRouteFile(text)).points).toEqual([{ lat: -35.1, lon: 149.1, alt_m: 20 }]);
  });
  it("a sea-level height on a point comes in empty", () =>
    expect(ok(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 0, 16, -35.1, 149.1, 600)))).points[0].alt_m).toBeNaN());
  it("skips a land item with a note", () => {
    const r = ok(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 16, -35.1, 149.1, 20), wpLine(2, 3, 21, 0, 0, 0))));
    expect(r.notes.join(" ")).toMatch(/Skipped 1 item that is not a route point \(land\)/);
  });
  it("names the line with the wrong number of columns (counting from 1, header included)", () =>
    expect(err(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), "1\t0\t3\t16\t-35.1")))).toBe(
      "Line 3: expected 12 columns, found 5."));
  it("names the line with a bad position", () =>
    expect(err(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 16, -35.1, 200, 20))))).toBe(
      "Line 3: position is not a valid lat/lon."));
  it("names the line with a number that isn't one", () =>
    expect(err(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 16, -35.1, 149.1, 20).replace("\t20\t", "\tabc\t"))))).toBe(
      "Line 3: not a number."));
});

describe("KML import", () => {
  const kml = (body: string) => `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;
  it("reads a LineString: lon first in the file, lat first in our points, heights empty", () => {
    const r = ok(readRouteFile(kml("<Placemark><LineString><coordinates>149.1,-35.1,30 149.2,-35.2,30</coordinates></LineString></Placemark>")));
    expect(r.format).toBe("kml");
    expect(r.points.map((p) => [p.lat, p.lon])).toEqual([[-35.1, 149.1], [-35.2, 149.2]]);
    expect(r.points.every((p) => Number.isNaN(p.alt_m))).toBe(true);
    expect(r.notes.join(" ")).toMatch(/KML has no height above home/);
  });
  it("reads coordinates over several lines with extra spaces, and a kml: prefix", () => {
    const body = "<kml:Placemark><kml:LineString><kml:coordinates>\n   149.1,-35.1\n\t149.2,-35.2,0  \n</kml:coordinates></kml:LineString></kml:Placemark>";
    expect(ok(readRouteFile(kml(body))).points).toHaveLength(2);
  });
  it("takes the first line when there are two, with a note", () => {
    const line = (lon: number) => `<Placemark><LineString><coordinates>${lon},-35.1 ${lon},-35.2</coordinates></LineString></Placemark>`;
    const r = ok(readRouteFile(kml(line(149.1) + line(150.1))));
    expect(r.points[0].lon).toBe(149.1);
    expect(r.notes.join(" ")).toMatch(/2 lines: took the first/);
  });
  it("with no line, reads the Points in file order", () => {
    const pt = (lon: number) => `<Placemark><Point><coordinates>${lon},-35.1,0</coordinates></Point></Placemark>`;
    expect(ok(readRouteFile(kml(pt(149.3) + pt(149.1)))).points.map((p) => p.lon)).toEqual([149.3, 149.1]);
  });
  it("a polygon alone is not a route", () =>
    expect(err(readRouteFile(kml("<Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>1,1 2,2 1,1</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>")))).toBe(
      "No route points in this file."));
  it("names the point with a bad position", () =>
    expect(err(readRouteFile(kml("<LineString><coordinates>149.1,-35.1 149.2,-95</coordinates></LineString>")))).toBe(
      "Point 2: position is not a valid lat/lon."));
});

describe("any format", () => {
  it("over 50 points is refused", () => {
    const pts = Array.from({ length: 51 }, (_, i) => ({ lat: -35 - i / 1000, lon: 149, alt_m: 20 }));
    expect(err(readRouteFile(toWaypoints(pts, HOME)))).toBe("This file has 51 route points; the limit is 50.");
  });
  it("no route points", () =>
    expect(err(readRouteFile("QGC WPL 110\n" + wpLine(0, 0, 16, 1, 1, 0)))).toBe("No route points in this file."));
  it("an unknown file", () =>
    expect(err(readRouteFile("hello"))).toBe("Unknown file: expected a .plan, .waypoints or .kml route."));
  it("an empty file", () =>
    expect(err(readRouteFile("  \n"))).toBe("Unknown file: expected a .plan, .waypoints or .kml route."));
  it("a byte-order mark at the start is fine", () =>
    expect(ok(readRouteFile("﻿" + toWaypoints(ROUTE, HOME))).points).toEqual(ROUTE));
});

describe("review fixes", () => {
  const file = (...lines: string[]) => ["QGC WPL 110", ...lines].join("\n");
  it(".waypoints: only the FIRST data line is home; a later index 0 is a route point", () => {
    const r = ok(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 16, -35.1, 149.1, 20), wpLine(0, 3, 16, -35.2, 149.2, 20))));
    expect(r.points).toHaveLength(2);
  });
  it(".waypoints: a first line that doesn't look like home is still home, but says so", () => {
    const r = ok(readRouteFile(file(wpLine(0, 3, 16, 50.45, 30.52, 20), wpLine(1, 3, 16, 50.46, 30.52, 20))));
    expect(r.points).toHaveLength(1);
    expect(r.notes.join(" ")).toMatch(/Line 2 was read as home/);
  });
  it(".waypoints: spline and loiter items are read as plain waypoints, with a note", () => {
    const r = ok(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 82, -35.1, 149.1, 20), wpLine(2, 3, 17, -35.2, 149.2, 25))));
    expect(r.points.map((p) => p.alt_m)).toEqual([20, 25]);
    expect(r.notes.join(" ")).toMatch(/Read 2 items as plain waypoints \(spline waypoint, loiter\)/);
  });
  it(".plan: a spline waypoint is read as a plain waypoint", () => {
    const plan = JSON.stringify({ mission: { items: [{ type: "SimpleItem", command: 82, frame: 3, params: [0, 0, 0, null, -35.1, 149.1, 20] }] } });
    expect(ok(readRouteFile(plan)).points).toEqual([{ lat: -35.1, lon: 149.1, alt_m: 20 }]);
  });
  it(".waypoints: hex and other odd numbers are refused", () =>
    expect(err(readRouteFile(file(wpLine(0, 0, 16, 1, 1, 0), wpLine(1, 3, 16, -35.1, 149.1, 20).replace("-35.1", "0x20"))))).toBe(
      "Line 3: not a number."));
  const kml = (body: string) => `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;
  const line = (c: string) => `<Placemark><LineString><coordinates>${c}</coordinates></LineString></Placemark>`;
  it("KML: a commented-out line is ignored", () => {
    const r = ok(readRouteFile(kml(`<!-- ${line("0.1,0.1")} -->` + line("149.1,-35.1 149.2,-35.2"))));
    expect(r.points.map((p) => p.lon)).toEqual([149.1, 149.2]);
    expect(r.notes.join(" ")).not.toMatch(/lines/);
  });
  it("KML: an empty <LineString/> does not swallow the pin after it", () => {
    const pin = "<Placemark><Point><coordinates>149.3,-35.3</coordinates></Point></Placemark>";
    const r = ok(readRouteFile(kml("<Placemark><LineString/></Placemark>" + pin + line("149.1,-35.1 149.2,-35.2"))));
    expect(r.points.map((p) => p.lon)).toEqual([149.1, 149.2]);
  });
  it("KML: a tuple with an empty part is refused (not read as 0)", () =>
    expect(err(readRouteFile(kml(line("149.1,-35.1 30.52,"))))).toBe("Point 2: expected lon,lat or lon,lat,alt."));
  it("KML: a tuple with 4 parts is refused", () =>
    expect(err(readRouteFile(kml(line("30.52,50.45,0,9"))))).toBe("Point 1: expected lon,lat or lon,lat,alt."));
});

