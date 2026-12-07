import type { L, Id, Drop, FitBoundsOptions, LatLng, MapOptions, MapPosition, Point, RustCallback, Json } from "./types";
import { global, setup, wait } from "./util";

const _maps = new Map<Id, L.Map>();
const _callbacks = new Map<Id, (map: L.Map) => void>();
const _promises = new Map<Id, Promise<L.Map>>();

function toPointExpression(point?: Point | null): L.PointTuple | undefined {
    return point ? [point.x, point.y] : undefined;
}

function toFitBoundsOptions(options?: FitBoundsOptions | null): L.FitBoundsOptions {
    const fitOptions: L.FitBoundsOptions = {};

    const paddingTopLeft = toPointExpression(options?.padding_top_left);
    const paddingBottomRight = toPointExpression(options?.padding_bottom_right);
    const padding = toPointExpression(options?.padding);

    if (paddingTopLeft) {
        fitOptions.paddingTopLeft = paddingTopLeft;
    }
    if (paddingBottomRight) {
        fitOptions.paddingBottomRight = paddingBottomRight;
    }
    if (padding) {
        fitOptions.padding = padding;
    }
    if (options?.max_zoom != null) {
        fitOptions.maxZoom = options.max_zoom;
    }
    if (options?.animate != null) {
        fitOptions.animate = options.animate;
    }
    if (options?.duration != null) {
        fitOptions.duration = options.duration;
    }
    if (options?.ease_linearity != null) {
        fitOptions.easeLinearity = options.ease_linearity;
    }
    if (options?.no_move_start != null) {
        fitOptions.noMoveStart = options.no_move_start;
    }

    return fitOptions;
}

export async function get_map(map_id: Id): Promise<L.Map> {
    let map = _maps.get(map_id);
    if (!map) {
        let p = _promises.get(map_id);
        if (!p) {
            p = new Promise<L.Map>((resolve) => {
                _callbacks.set(map_id, resolve);
            });
            _promises.set(map_id, p);
        }
        map = await p;
    }
    return map;
}

export async function update_map(map_id: Id, initial_position: MapPosition, options: MapOptions): Promise<void> {
    const l = await setup();

    const map = _maps.get(map_id) ?? l.map(`dioxus-leaflet-map-${map_id}`, {
        zoomControl: options.zoom_control,
        scrollWheelZoom: options.scroll_wheel_zoom,
        doubleClickZoom: options.double_click_zoom,
        touchZoom: options.touch_zoom,
        dragging: options.dragging,
        keyboard: options.keyboard,
        attributionControl: options.attribution_control,
        zoomSnap: options.zoom_snap,
        // A tile shows at once. With a fade, a map that shows at `dioxus-leaflet-ready` is still pale.
        fadeAnimation: false
    });

    // Fit the bounds before the first tiles load. A view that changes after the start cancels
    // its first tiles, and a cancelled tile does not go into the cache of the browser.
    const fit = options.fit_bounds;
    const bounds = fit ? l.latLngBounds(fit.bounds.south_west, fit.bounds.north_east) : null;
    const fitBounds = () => {
        const size = map.getSize();
        const ok = bounds !== null && bounds.isValid() && size.x > 0 && size.y > 0;
        if (ok) {
            map.fitBounds(bounds, toFitBoundsOptions(fit!.options));
        }
        return ok;
    };
    if (!fitBounds()) {
        map.setView(initial_position.coordinates, initial_position.zoom);
    }

    // With a flavor, protomaps-leaflet paints vector tiles.
    const tl = options.tile_layer;
    const common = { attribution: tl.attribution, minZoom: tl.min_zoom, maxZoom: tl.max_zoom };
    const layer: L.GridLayer = tl.flavor
        ? (await global<any>("protomapsL")).leafletLayer({ ...common, url: tl.url, flavor: tl.flavor, lang: "en" })
        : l.tileLayer(tl.url, { ...common, subdomains: tl.subdomains });
    // The class `dioxus-leaflet-ready` marks a map whose first tiles are drawn. A page can hide the
    // map until then. Leaflet also fires `load` after tiles that failed.
    layer.once("load", () => map.getContainer().classList.add("dioxus-leaflet-ready"));
    layer.addTo(map);

    _maps.set(map_id, map);

    // Resolve the promises that wait for this map.
    if (_callbacks.has(map_id)) {
        const callback = _callbacks.get(map_id)!;
        callback(map);
        _callbacks.delete(map_id);
        _promises.delete(map_id);
    }

    // Measure the container again: its size can change after the start. Fit again only then.
    await wait(100);
    // The page removed the map during the wait.
    if (_maps.get(map_id) !== map) {
        return;
    }
    const before = map.getSize();
    map.invalidateSize();
    if (!before.equals(map.getSize()) || before.x === 0 || before.y === 0) {
        fitBounds();
    }
}

export function delete_map(map_id: Id) {
    // Remove the Leaflet instance. This removes all layers. Also remove the `get_map` waiters
    // that no map resolved. If not, a new map with the same id can resolve them.
    const map = _maps.get(map_id);
    if (map) {
        // Leaflet 1.9 does not stop a zoom animation in `remove`. The timer of the animation then
        // reads a pane that is gone, and throws.
        (map as any)._animatingZoom = false;
        map.remove();
    }
    _maps.delete(map_id);
    _callbacks.delete(map_id);
    _promises.delete(map_id);
}

export async function on_map_click(map_id: Id, callback: RustCallback<number[], void>): Promise<void> {
    await setup();
    const map = await get_map(map_id);
    if (!map) {
        throw new Error(`Map with id ${map_id} not found when setting onClick handler`);
    }

    map.on("click", async (e: L.LeafletMouseEvent) => {
        try {
            await callback([e.latlng.lat, e.latlng.lng]);
        } catch (error) {
            console.error("Error in on_map_click callback:", error);
        }
    });
}

export async function on_map_move(map_id: Id, callback: RustCallback<number[], void>, drop: Drop): Promise<void> {
    await setup();
    const map = await get_map(map_id);
    if (!map) {
        throw new Error(`Map with id ${map_id} not found when setting onMove handler`);
    }

    const handler = async () => {
        const center = map.getCenter();
        const zoom = map.getZoom();
        try {
            await callback([center.lat, center.lng, zoom]);
        } catch (error) {
            console.error("Error in map_on_move callback:", error);
        }
    };
    map.on("move", handler);
    // A pan animation fires `move` after the component drops, until `delete_map` stops it.
    drop.then(() => map.off("move", handler));
}

export async function on_map_drag(map_id: Id, callback: RustCallback<void, void>): Promise<void> {
    const map = await get_map(map_id);
    // Only a drag by the user fires `dragstart`. A `panTo` call does not.
    map.on("dragstart", async () => {
        try {
            await callback();
        } catch (error) {
            console.error("Error in on_map_drag callback:", error);
        }
    });
}

const ZOOM_GESTURES = ["touchZoom", "scrollWheelZoom", "doubleClickZoom"] as const;

export async function follow_map(map_id: Id, center: LatLng | null): Promise<void> {
    const map = await get_map(map_id);
    // The page removed the map during the wait.
    if (_maps.get(map_id) !== map) {
        return;
    }
    // Leaflet reads these options at the start of each gesture. "center" zooms about the center
    // of the map. The value is `true` or "center" only when `MapOptions` turned the gesture on.
    for (const gesture of ZOOM_GESTURES) {
        if (map.options[gesture]) {
            map.options[gesture] = center ? "center" : true;
        }
    }
    if (center) {
        // A linear glide of 1 s fits a position that arrives about once each second.
        map.panTo(center, { animate: true, duration: 1, easeLinearity: 1 });
    }
}
