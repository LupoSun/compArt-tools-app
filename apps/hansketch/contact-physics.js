/* Whole-form contacts for gravity studies. Scratch bodies exist for one pass.
   Geometry and velocity always come from the editable points, so moving, undoing
   or reloading a form never leaves a second simulation out of sync. */
const HanSketchContacts = (() => {
    "use strict";
    const pool = [], bodies = [], guides = [];
    const active = new WeakSet();
    let used = 0, scale = 1;
    function begin(ps) {
        for (let i = 0; i < bodies.length; i++) active.delete(bodies[i].obj);
        for (let i = 0; i < used; i++) pool[i].obj = null;
        bodies.length = guides.length = used = 0;
        scale = ps;
    }

    function body(x, y, radius, count) {
        if (used === pool.length) pool.push({ xs: [], ys: [] });
        const b = pool[used++];
        b.x = x; b.y = y; b.r = radius; b.n = count;
        b.vx = b.vy = b.spin = b.im = b.ii = 0;
        b.extent = radius;
        b.friction = 0;
        b.touching = false; b.sliding = false;
        return b;
    }

    // Coordinates relative to the centre keep projections cheap when resolving
    // several contacts in succession. An open guide is a series of segments.
    function guide(points, closed) {
        const n = points.length;
        if (n < 2) return;
        for (let i = 0; i < n - 1; i++) {
            const count = closed ? n : 2;
            let x = 0, y = 0;
            for (let j = i; j < i + count; j++) { x += points[j].x; y += points[j].y; }
            const b = body(x / count, y / count, closed ? 0 : scale, count);
            for (let j = 0; j < count; j++) {
                const dx = b.xs[j] = points[i + j].x - b.x;
                const dy = b.ys[j] = points[i + j].y - b.y;
                b.extent = Math.max(b.extent, Math.hypot(dx, dy) + b.r);
            }
            guides.push(b);
            if (closed) break;
        }
    }

    function add(obj, n, particleRadius, mass, friction, retention, environment) {
        const points = obj.chain;
        let x = 0, y = 0, vx = 0, vy = 0;
        for (let i = 0; i < n; i++) {
            const p = points[i];
            x += p.x; y += p.y; vx += p.vx; vy += p.vy;
        }
        x /= n; y /= n;
        const b = body(x, y, particleRadius, n === 1 ? 0 : n);
        b.obj = obj; b.im = 1 / mass; b.friction = friction;
        b.ox = x; b.oy = y; b.vx = vx / n; b.vy = vy / n;
        const oldVx = b.vx, oldVy = b.vy;
        environment(b, obj, scale);
        b.fx = b.vx - oldVx; b.fy = b.vy - oldVy;
        b.vx *= retention; b.vy *= retention;
        // Use the soft solver's displacement limit for sustained fields and dragging.
        const speed = Math.hypot(b.vx, b.vy), limit = 24 * scale;
        if (speed > limit) {
            b.vx *= limit / speed;
            b.vy *= limit / speed;
        }
        let moment = 0, angular = 0, minRadius = Infinity;
        for (let i = 0; i < n && n > 1; i++) {
            const p = points[i], dx = p.x - x, dy = p.y - y;
            const r2 = dx * dx + dy * dy;
            moment += r2;
            angular += dx * p.vy - dy * p.vx;
            b.extent = Math.max(b.extent, Math.sqrt(r2));
            minRadius = Math.min(minRadius, Math.sqrt(r2));
        }
        if (moment > 0) {
            b.spin = Math.max(-0.2, Math.min(0.2, angular / moment * retention));
            b.ii = b.im * n / moment;
            // A round outline rolls on its radius, without catching on samples.
            if (n >= 12 && minRadius > b.extent * 0.995) {
                b.r = b.extent;
                b.n = 0;
            }
        }
        b.cos = Math.cos(b.spin); b.sin = Math.sin(b.spin);
        for (let i = 0; i < b.n; i++) {
            const dx = points[i].x - x, dy = points[i].y - y;
            b.xs[i] = dx * b.cos - dy * b.sin;
            b.ys[i] = dx * b.sin + dy * b.cos;
        }
        active.add(obj);
        bodies.push(b);
    }

    // The drawn Catmull–Rom curve can extend beyond the polygon of samples.
    // Its deviation from the chord is t(1-t)/2 times a blend of the two
    // second differences, so 1/8 of the largest length bounds the extra
    // support needed. Corners use a straight tangent. Circles already have
    // their exact rolling radius.
    function guideMargin(b) {
        if (b.obj.isParticle) return 0;
        const pts = b.obj.chain, n = b.n;
        let maxSq = 0;
        for (let i = 0; i < n; i++) {
            const p = pts[i];
            if (p.corner) continue;
            const prev = pts[(i+n-1)%n], next = pts[(i+1)%n];
            const x = prev.x + next.x - 2*p.x, y = prev.y + next.y - 2*p.y;
            maxSq = Math.max(maxSq, x*x + y*y);
        }
        return scale + Math.sqrt(maxSq) / 8;
    }

    // Project the two silhouettes onto an edge normal. Support intervals also
    // give a contact point for torque. Concavities are treated as solid here.
    let depth, nx, ny, hitX, hitY;
    function project(b, x, y) {
        let lo = Infinity, hi = -Infinity, lowT = 0, highT = 0, lows = 0, highs = 0;
        for (let i = 0; i < b.n; i++) {
            const d = b.xs[i] * x + b.ys[i] * y, t = b.ys[i] * x - b.xs[i] * y;
            if (d < lo - 1e-5) { lo = d; lowT = t; lows = 1; }
            else if (d <= lo + 1e-5) { lowT += t; lows++; }
            if (d > hi + 1e-5) { hi = d; highT = t; highs = 1; }
            else if (d >= hi - 1e-5) { highT += t; highs++; }
        }
        const offset = b.x * x + b.y * y, tangent = b.y * x - b.x * y;
        b.lo = offset + (b.n ? lo : 0) - b.r;
        b.hi = offset + (b.n ? hi : 0) + b.r;
        b.lowT = tangent + (lows ? lowT / lows : 0);
        b.highT = tangent + (highs ? highT / highs : 0);
        b.lows = lows; b.highs = highs;
    }
    function axis(a, b, x, y) {
        const length = Math.sqrt(x*x + y*y);
        if (length < 1e-8) return true;
        x /= length; y /= length;
        project(a, x, y); project(b, x, y);
        const left = a.hi - b.lo, right = b.hi - a.lo;
        if (left < 0 || right < 0) return false;
        if (Math.min(left, right) < depth) {
            const positive = right < left;
            depth = positive ? right : left;
            nx = positive ? x : -x; ny = positive ? y : -y;
            const d = positive ? a.lo : a.hi;
            const ta = positive ? a.lowT : a.highT, tb = positive ? b.highT : b.lowT;
            const t = (positive ? a.lows : a.highs) <= 1 ? ta :
                (positive ? b.highs : b.lows) <= 1 ? tb : (ta + tb) / 2;
            hitX = d * x - t * y; hitY = d * y + t * x;
        }
        return true;
    }
    function edges(a, b, flip) {
        if (!a.n) return true;
        let closest = Infinity, dx = 0, dy = 0;
        for (let i = 0, j = a.n - 1; i < a.n; j = i++) {
            if (!axis(flip ? b : a, flip ? a : b, a.ys[i] - a.ys[j], a.xs[j] - a.xs[i])) return false;
            if (!b.n) {
                const x = a.x + a.xs[i] - b.x, y = a.y + a.ys[i] - b.y;
                const d = x*x + y*y;
                if (d < closest) { closest = d; dx = x; dy = y; }
            }
        }
        return b.n || axis(flip ? b : a, flip ? a : b, dx, dy);
    }

    // Inelastic normal impulse and bounded tangential friction at the contact.
    function resolve(a, b, x, y, overlap, px, py) {
        const ax = px - a.x, ay = py - a.y, bx = px - b.x, by = py - b.y;
        const inv = a.im + b.im;
        a.touching = b.touching = true;
        // A small downhill acceleration must be allowed to build up. The
        // rest threshold is only for supported contacts and particle piles.
        if (!b.im && Math.abs(a.fx*y - a.fy*x) > a.friction * Math.abs(a.fx*x + a.fy*y) + 1e-7) {
            a.sliding = true;
        }
        a.x += x * overlap * a.im / inv; a.y += y * overlap * a.im / inv;
        b.x -= x * overlap * b.im / inv; b.y -= y * overlap * b.im / inv;
        const vx = a.vx - ay * a.spin - b.vx + by * b.spin;
        const vy = a.vy + ax * a.spin - b.vy - bx * b.spin;
        const vn = vx * x + vy * y;
        if (vn >= 0) return;
        const ca = ax * y - ay * x, cb = bx * y - by * x;
        const normal = -vn / (inv + ca*ca*a.ii + cb*cb*b.ii);
        const ta = ax * x + ay * y, tb = bx * x + by * y;
        const limit = normal * (b.im ? (a.friction + b.friction) / 2 : a.friction);
        const tangent = Math.max(-limit, Math.min(limit, (vx * y - vy * x) / (inv + ta*ta*a.ii + tb*tb*b.ii)));
        const ix = normal * x - tangent * y, iy = normal * y + tangent * x;
        a.vx += ix * a.im; a.vy += iy * a.im; a.spin += (ax * iy - ay * ix) * a.ii;
        b.vx -= ix * b.im; b.vy -= iy * b.im; b.spin -= (bx * iy - by * ix) * b.ii;
    }
    function collide(a, b) {
        const dx = a.x - b.x, dy = a.y - b.y, size = a.extent + b.extent;
        const d2 = dx*dx + dy*dy;
        if (d2 > size*size) return;
        if (!a.n && !b.n) {
            const d = Math.sqrt(d2);
            const x = d ? dx / d : 0, y = d ? dy / d : -1;
            resolve(a, b, x, y, size - d, a.x - x*a.r, a.y - y*a.r);
            return;
        }
        depth = Infinity;
        if (!edges(a, b) || !edges(b, a, true) || !Number.isFinite(depth)) return;
        resolve(a, b, nx, ny, depth, hitX, hitY);
    }
    const wall = {x:0, y:0, vx:0, vy:0, spin:0, im:0, ii:0};
    function bounds(a, w, h) {
        if (a.x <= a.extent || w - a.x <= a.extent) {
            project(a, 1, 0);
            if (a.lo <= 0) resolve(a, wall, 1, 0, -a.lo, 0, a.lowT);
            else if (a.hi >= w) resolve(a, wall, -1, 0, a.hi-w, w, a.highT);
        }
        if (a.y <= a.extent || h - a.y <= a.extent) {
            project(a, 0, 1);
            if (a.lo <= 0) resolve(a, wall, 0, 1, -a.lo, -a.lowT, 0);
            else if (a.hi >= h) resolve(a, wall, 0, -1, a.hi-h, -a.highT, h);
        }
    }

    function place(b, points) {
        for (let i = 0; i < points.length; i++) {
            const p = points[i], dx = p.x - b.ox, dy = p.y - b.oy;
            const x = dx * b.cos - dy * b.sin, y = dx * b.sin + dy * b.cos;
            p.x = b.x + x; p.y = b.y + y;
            p.vx = b.vx - y*b.spin; p.vy = b.vy + x*b.spin;
        }
    }
    function byLeft(a, b) { return (a.x - a.extent) - (b.x - b.extent); }
    function solve(w, h, circles, polygons, fields, collideForms) {
        if (!bodies.length) return;
        for (let i = 0; i < circles.length; i++) {
            const c = circles[i]; guides.push(body(c.x, c.y, c.radius, 0));
        }
        const firstPolygon = guides.length;
        for (let i = 0; i < polygons.length; i++) guide(polygons[i].points, polygons[i].closed !== false);
        const endPolygon = guides.length;
        for (let i = 0; i < fields.length; i++) if (fields[i].solid) guide(fields[i].path, false);
        // Subdivide rapid translations to avoid skipping thin paths. The sweep
        // visits nearby pairs once per iteration even for very large particles.
        let speed = 0, stride = 6 * scale;
        for (let i = 0; i < bodies.length; i++) {
            const b = bodies[i];
            b.guideMargin = endPolygon > firstPolygon ? guideMargin(b) : 0;
            speed = Math.max(speed, Math.hypot(b.vx, b.vy));
            stride = Math.min(stride, Math.max(scale, b.extent * 0.5));
        }
        const steps = Math.max(1, Math.min(12, Math.ceil(speed / stride)));
        for (let s = 0; s < steps; s++) {
            for (let i = 0; i < bodies.length; i++) {
                const b = bodies[i]; b.x += b.vx / steps; b.y += b.vy / steps;
            }
            if (collideForms) bodies.sort(byLeft);
            for (let pass = 0; pass < 6; pass++) {
                for (let i = 0; i < bodies.length; i++) {
                    const a = bodies[i];
                    if (collideForms) for (let j = i+1; j < bodies.length; j++) {
                        const b = bodies[j];
                        if (b.x - b.extent > a.x + a.extent) break;
                        collide(a,b);
                    }
                    for (let j = 0; j < firstPolygon; j++) collide(a, guides[j]);
                    // Expand only for polygon guides. Canvas bounds, other
                    // bodies and the contact radius used for rolling stay intact.
                    const radius = a.r, extent = a.extent;
                    a.r += a.guideMargin;
                    a.extent += a.guideMargin;
                    for (let j = firstPolygon; j < endPolygon; j++) collide(a, guides[j]);
                    a.r = radius; a.extent = extent;
                    for (let j = endPolygon; j < guides.length; j++) collide(a, guides[j]);
                    bounds(a, w, h);
                }
            }
        }
        for (let i = 0; i < bodies.length; i++) {
            const b = bodies[i];
            if (b.touching && !b.sliding && Math.hypot(b.vx, b.vy, b.spin*b.extent) < (b.obj.isParticle ? 0.10 : 0.04)*scale) {
                b.vx = b.vy = b.spin = 0;
                if (b.obj.isParticle && Math.hypot(b.x-b.ox, b.y-b.oy) < scale*0.24) { b.x=b.ox; b.y=b.oy; }
            }
            place(b, b.obj.chain);
            const holes = b.obj.holes;
            if (holes) for (let j = 0; j < holes.length; j++) place(b, holes[j].chain);
        }
    }
    return {begin, add, solve, active};
})();
