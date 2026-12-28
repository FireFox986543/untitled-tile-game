const TAU = Math.PI * 2;
let PIXELS_PER_UNIT = 96;
let PX = PIXELS_PER_UNIT;
let gravity = { x: 0, y: -40 };
let groundY = -650 / PX, groundEnabled = true;
let tileTerrain = null;
const terrainTileStepCache = new Map(), terrainChunkInfoStepCache = new Map();
const terrainContactBody = { id: "tile-terrain", x: 0, y: 0, angle: 0, vx: 0, vy: 0, omega: 0, invMass: 0, invInertia: 0, isStatic: true, sleeping: true, friction: .9, restitution: 0 };
const FIXED_DT = 1 / 120;
const SOLVER_ITERATIONS = 6;
const POSITION_ITERATIONS = 4;
// Restitution is measured in world units/second (96 px = 1 unit).
// 0.365 units/s corresponds to the former 35 px/s low-speed bounce cutoff.
const RESTITUTION_VELOCITY_THRESHOLD = 35 / PIXELS_PER_UNIT;
const GRID_CELL_SIZE = 4;
let broadphasePairs = 0, narrowphaseTests = 0;
let debugCells = new Map(), staticMode = false;
const perf = { step: 0, contacts: 0, broadphase: 0, narrowphase: 0, broadphasePosition: 0, narrowphasePosition: 0, solver: 0, ropes: 0, render: 0, cells: 0, substeps: 1 };
const smoothPerf = (old, value) => old * .85 + value * .15;
const contactCache = new Map();
let dynamicSpatialHash = new Map(), dynamicBodiesSnapshot = [];
const RECOVERY_POSITION = { x: 400 / PX, y: 100 / PX };
const COLORS = ["#4da6dc", "#e6a04b", "#6fc18c", "#b58ae5", "#e17682", "#dfca62"];

// Collision layers are category bitfields, matching Unity's layer-mask model.
// A pair collides only when both objects include the other's category in their mask.
const COLLISION_LAYER_TERRAIN = 1 << 0;
const COLLISION_LAYER_PLAYER = 1 << 1;
const COLLISION_LAYER_OBJECTS = 1 << 2;
const COLLISION_LAYER_DEFAULT = COLLISION_LAYER_OBJECTS;
const COLLISION_MASK_ALL = 0xFFFFFFFF;
const TERRAIN_COLLISION_FILTER = {
    collisionLayer: COLLISION_LAYER_TERRAIN,
    collisionMask: COLLISION_MASK_ALL
};
function normalizeCollisionBits(value, fallback) {
    if (value == null) return fallback >>> 0;
    const n = Number(value);
    return Number.isFinite(n) ? (Math.trunc(n) >>> 0) : (fallback >>> 0);
}
function collisionFilterAllows(a, b) {
    const aLayer = normalizeCollisionBits(a?.collisionLayer, COLLISION_LAYER_DEFAULT);
    const aMask = normalizeCollisionBits(a?.collisionMask, COLLISION_MASK_ALL);
    const bLayer = normalizeCollisionBits(b?.collisionLayer, COLLISION_LAYER_DEFAULT);
    const bMask = normalizeCollisionBits(b?.collisionMask, COLLISION_MASK_ALL);
    return (aMask & bLayer) !== 0 && (bMask & aLayer) !== 0;
}
function setCollisionFilter(target, layer, mask) {
    if (!target) return target;
    if (layer !== undefined) target.collisionLayer = normalizeCollisionBits(layer, COLLISION_LAYER_DEFAULT);
    if (mask !== undefined) target.collisionMask = normalizeCollisionBits(mask, COLLISION_MASK_ALL);
    contactCache.clear();
    if (target.isStatic) staticBVHDirty = true;
    wakeBody(target);
    return target;
}
function normalizePartCollisionFilter(part) {
    const layer = part.collisionLayer ?? part.layer;
    const mask = part.collisionMask ?? part.mask;
    return {
        ...(layer == null ? {} : { collisionLayer: normalizeCollisionBits(layer, COLLISION_LAYER_DEFAULT) }),
        ...(mask == null ? {} : { collisionMask: normalizeCollisionBits(mask, COLLISION_MASK_ALL) })
    };
}
let bodies = [], ropes = [], staticColliders = [], staticBVH = null, staticBVHDirty = true, nextId = 1, nextStaticId = 1;
let ropeCreation = null, nextRopeId = 1;
let paused = false, accumulator = 0, lastTime = 0;
let drag = null, pan = null, spaceDown = false;
let viewWidth = 800, viewHeight = 500, pixelRatio = 1;
let frameCounter = 0, fpsTimer = 0;

const dot = (a, b) => a.x * b.x + a.y * b.y;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const crossSV = (s, v) => ({ x: -s * v.y, y: s * v.x });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (v, s) => ({ x: v.x * s, y: v.y * s });
const length = v => Math.hypot(v.x, v.y);
const normalize = v => { const l = length(v) || 1; return { x: v.x / l, y: v.y / l }; };

// Public RigidBody-style methods are attached to every body returned by the engine.
// Force accumulators are consumed after a complete fixed simulation step.
function RigidBody2D() { }
RigidBody2D.prototype.applyForce = function (force, point = null, mode = "force") {
    if (typeof point === "string") { mode = point; point = null; }
    if (this.isStatic || this.isKinematic) return this;
    const fx = Number(force?.x) || 0, fy = Number(force?.y) || 0;
    if (mode === "impulse") return this.applyImpulse({ x: fx, y: fy }, point);
    if (mode === "velocityChange") { this.vx += fx; this.vy += fy; wakeBody(this); return this; }
    const scale = mode === "acceleration" ? this.mass : 1;
    this.forceX += fx * scale; this.forceY += fy * scale;
    if (point) this.torque += cross({ x: point.x - this.x, y: point.y - this.y }, { x: fx * scale, y: fy * scale });
    wakeBody(this); return this;
};
RigidBody2D.prototype.addForce = RigidBody2D.prototype.applyForce;
RigidBody2D.prototype.addForceAtPosition = function (force, point, mode = "force") { return this.applyForce(force, point, mode); };
RigidBody2D.prototype.applyTorque = function (value) { if (!this.isStatic && !this.isKinematic && !this.fixedRotation) { this.torque += Number(value) || 0; wakeBody(this); } return this; };
RigidBody2D.prototype.addTorque = RigidBody2D.prototype.applyTorque;
RigidBody2D.prototype.applyImpulse = function (impulse, point = null) {
    if (this.isStatic || this.isKinematic) return this;
    const ix = Number(impulse?.x) || 0, iy = Number(impulse?.y) || 0;
    this.vx += ix * this.invMass; this.vy += iy * this.invMass;
    if (point) this.omega += cross({ x: point.x - this.x, y: point.y - this.y }, { x: ix, y: iy }) * this.invInertia;
    wakeBody(this); return this;
};
RigidBody2D.prototype.addImpulseAtPosition = function (impulse, point) { return this.applyImpulse(impulse, point); };
RigidBody2D.prototype.setVelocity = function (v) { if (!this.isStatic) { this.vx = Number(v?.x) || 0; this.vy = Number(v?.y) || 0; wakeBody(this); } return this; };
RigidBody2D.prototype.setAngularVelocity = function (v) { if (!this.isStatic && !this.fixedRotation) { this.omega = Number(v) || 0; wakeBody(this); } return this; };
RigidBody2D.prototype.setMass = function (m) { setBodyMass(this, m); return this; };
RigidBody2D.prototype.setPosition = function (v) { this.position = v; return this; };
RigidBody2D.prototype.setRotation = function (v) { this.rotation = v; return this; };
RigidBody2D.prototype.setStatic = function (value = true) { setBodyStatic(this, value); return this; };
RigidBody2D.prototype.setKinematic = function (value = true) { setBodyType(this, value ? "kinematic" : "dynamic"); return this; };
RigidBody2D.prototype.setBodyType = function (type) { setBodyType(this, type); return this; };
RigidBody2D.prototype.setFixedRotation = function (value = true) { setBodyFixedRotation(this, value); return this; };
RigidBody2D.prototype.setCollisionFilter = function (layer, mask) { return setCollisionFilter(this, layer, mask); };
RigidBody2D.prototype.setPartCollisionFilter = function (index, layer, mask) {
    if (this.type !== "compound") throw new TypeError("setPartCollisionFilter is only available on compound bodies.");
    const part = this.parts[index];
    if (!part) throw new RangeError("Compound part index is out of range.");
    if (layer !== undefined) part.collisionLayer = normalizeCollisionBits(layer, this.collisionLayer);
    if (mask !== undefined) part.collisionMask = normalizeCollisionBits(mask, this.collisionMask);
    contactCache.clear(); wakeBody(this); return this;
};
RigidBody2D.prototype.wakeUp = function () { wakeBody(this); return this; };
RigidBody2D.prototype.sleep = function () { if (!this.isStatic && !this.isKinematic) { this.sleeping = true; this.sleepTime = .5; this.vx = this.vy = this.omega = 0; this.forceX = this.forceY = this.torque = 0; } return this; };
RigidBody2D.prototype.getWorldPoint = function (local) { return localToWorld(this, local); };
RigidBody2D.prototype.getLocalPoint = function (point) { return worldToLocal(this, point); };
RigidBody2D.prototype.destroy = function () { removeBody(this); return this; };
RigidBody2D.prototype.collideWithRopes = true;
Object.defineProperties(RigidBody2D.prototype, {
    position: { get() { return { x: this.x, y: this.y }; }, set(v) { this.x = Number(v?.x) || 0; this.y = Number(v?.y) || 0; if (this.isStatic) staticBVHDirty = true; wakeBody(this); } },
    velocity: { get() { return { x: this.vx, y: this.vy }; }, set(v) { this.setVelocity(v); } },
    linearVelocity: { get() { return { x: this.vx, y: this.vy }; }, set(v) { this.setVelocity(v); } },
    angularVelocity: { get() { return this.omega; }, set(v) { this.setAngularVelocity(v); } },
    rotation: { get() { return this.angle; }, set(v) { this.angle = Number(v) || 0; if (this.isStatic) staticBVHDirty = true; wakeBody(this); } },
    bodyType: { get() { return this.isStatic ? "static" : this.isKinematic ? "kinematic" : "dynamic"; }, set(v) { setBodyType(this, v); } },
    isAwake: { get() { return !this.sleeping && !this.isStatic; } },
    // True when the most recent physics substep found an upward-facing support contact.
    isGrounded: { get() { return !!this.grounded; } }
});
function attachBodyAPI(b) {
    Object.setPrototypeOf(b, RigidBody2D.prototype);
    b.collisionsEnabled = true;
    b.collisionLayer = normalizeCollisionBits(b.collisionLayer, COLLISION_LAYER_DEFAULT);
    b.collisionMask = normalizeCollisionBits(b.collisionMask, COLLISION_MASK_ALL);
    const fixedRotation = !!b.fixedRotation;
    delete b.fixedRotation;
    b._fixedRotation = fixedRotation;
    Object.defineProperty(b, "fixedRotation", {
        enumerable: true,
        configurable: false,
        get() { return this._fixedRotation; },
        set(value) { setBodyFixedRotation(this, value); }
    });
    b.forceX = 0; b.forceY = 0; b.torque = 0;
    return b;
}

function makeBox(x, y, w, h, mass, color, angle = 0, restitution = 0.15, friction = 0.9) {
    const inertia = mass * (w * w + h * h) / 12;
    return attachBodyAPI({
        id: nextId++, type: "box", x, y, w, h, radius: 0, angle, vx: 0, vy: 0, omega: 0,
        mass, invMass: 1 / mass, inertia, invInertia: 1 / inertia, isStatic: false, isKinematic: false, fixedRotation: false,
        sleeping: false, sleepTime: 0,
        restitution: clamp(Number(restitution), 0, 1),
        friction: clamp(Number(friction), 0, 3), color
    });
}

function recalculateMassProperties(b) {
    b.invMass = 1 / b.mass;
    if (b.type === "compound") {
        let area = 0;
        for (const p of b.parts) area += p.w * p.h;
        const density = b.mass / area;
        let inertia = 0;
        for (const p of b.parts) {
            const partMass = density * p.w * p.h;
            inertia += partMass * (p.w * p.w + p.h * p.h) / 12;
            inertia += partMass * (p.x * p.x + p.y * p.y);
        }
        b.inertia = Math.max(inertia, 1e-8);
    } else if (b.type === "circle") {
        b.inertia = .5 * b.mass * b.radius * b.radius;
    } else {
        b.inertia = b.mass * (b.w * b.w + b.h * b.h) / 12;
    }
    b.invMass = (b.isStatic || b.isKinematic) ? 0 : 1 / b.mass;
    b.invInertia = (b.isStatic || b.isKinematic || b.fixedRotation) ? 0 : 1 / Math.max(b.inertia, 1e-8);
    if (b.isStatic) { b.vx = 0; b.vy = 0; b.omega = 0; b.forceX = b.forceY = b.torque = 0; b.sleeping = true; }
    else if (b.isKinematic) { b.forceX = b.forceY = b.torque = 0; b.sleeping = false; b.sleepTime = 0; }
    else if (b.fixedRotation) { b.omega = 0; b.torque = 0; }
}
function setBodyMass(b, mass) {
    b.mass = clamp(Number(mass) || b.mass, .1, 1000);
    recalculateMassProperties(b);
    wakeBody(b);
}
function makeCircle(x, y, r, mass, color, restitution = 0.15, friction = 0.9) {
    const inertia = .5 * mass * r * r;
    return attachBodyAPI({
        id: nextId++, type: "circle", x, y, w: r * 2, h: r * 2, radius: r, angle: 0, vx: 0, vy: 0, omega: 0,
        mass, invMass: 1 / mass, inertia, invInertia: 1 / inertia, isStatic: false, isKinematic: false, fixedRotation: false,
        restitution: clamp(Number(restitution), 0, 1),
        friction: clamp(Number(friction), 0, 3), color, sleeping: false, sleepTime: 0
    });
}
function makeCompound(x, y, parts, mass, color, restitution = 0.15, friction = 0.9) {
    // Parts are axis-aligned rectangles in body-local coordinates. Their areas
    // define a uniform density; offsets are shifted so the body origin is its COM.
    const clean = parts.map(p => ({
        x: Number(p.x) || 0, y: Number(p.y) || 0,
        w: Math.max(.005, Number(p.w) || .01), h: Math.max(.005, Number(p.h) || .01),
        ...normalizePartCollisionFilter(p)
    }));
    let totalArea = 0, cx = 0, cy = 0;
    for (const p of clean) {
        const a = p.w * p.h; totalArea += a; cx += p.x * a; cy += p.y * a;
    }
    cx /= totalArea; cy /= totalArea;
    for (const p of clean) { p.x -= cx; p.y -= cy; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of clean) {
        minX = Math.min(minX, p.x - p.w / 2); maxX = Math.max(maxX, p.x + p.w / 2);
        minY = Math.min(minY, p.y - p.h / 2); maxY = Math.max(maxY, p.y + p.h / 2);
    }
    const b = attachBodyAPI({
        id: nextId++, type: "compound", x, y, w: maxX - minX, h: maxY - minY,
        parts: clean, angle: 0, vx: 0, vy: 0, omega: 0, mass: clamp(mass, .1, 1000),
        restitution: clamp(Number(restitution), 0, 1),
        friction: clamp(Number(friction), 0, 3),
        color, isStatic: false, isKinematic: false, fixedRotation: false, sleeping: false, sleepTime: 0
    });
    recalculateMassProperties(b);
    return b;
}
/*function addLShape(mass=clamp(+$("mass").value||7,.1,1000)) {
  selectedRope=null;
  const w=90/PX,h=100/PX,t=30/PX;
  const b=makeCompound(camera.x+(Math.random()-.5)*100/PX,camera.y+150/PX,[
    {x:-(w-t)/2,y:0,w:t,h},
    {x:(w-t)/4,y:(h-t)/2,w:w-t,h:t}
  ],clamp(Number(mass)||7,.1,1000),COLORS[Math.floor(Math.random()*COLORS.length)]);
  if(staticMode)setBodyStatic(b,true); bodies.push(b);selected=b;updateUI();
}*/
function wakeBody(b) { if (!b || b.isStatic) return; b.sleeping = false; b.sleepTime = 0; }
function setBodyType(b, type) {
    if (!b) return;
    if (type !== "dynamic" && type !== "static" && type !== "kinematic")
        throw new TypeError('Body type must be "dynamic", "static", or "kinematic".');
    b.isStatic = type === "static";
    b.isKinematic = type === "kinematic";
    staticBVHDirty = true;
    recalculateMassProperties(b);
    if (b.isStatic) {
        b.vx = b.vy = b.omega = 0;
        b.forceX = b.forceY = b.torque = 0;
        b.sleeping = true;
    } else {
        b.sleeping = false;
        b.sleepTime = 0;
    }
    contactCache.clear();
}
function setBodyStatic(b, value) { setBodyType(b, value ? "static" : "dynamic"); }
function setBodyFixedRotation(b, value) {
    if (!b) return;
    b._fixedRotation = !!value;
    if (b.fixedRotation) { b.omega = 0; b.torque = 0; }
    recalculateMassProperties(b);
    wakeBody(b);
    contactCache.clear();
}
function removeBody(body) {
    if (!body) return;
    bodies = bodies.filter(b => b !== body); staticBVHDirty = true;
    ropes = ropes.filter(r => r.a.body !== body && r.b.body !== body);
    if (selected === body) selected = null;
    if (selectedRope && !ropes.includes(selectedRope)) selectedRope = null;
    if (ropeCreation?.first?.body === body) ropeCreation = null;
    contactCache.clear();
}
/*function addCircle(r,m) {
  selectedRope=null;
  const b=makeCircle(camera.x+(Math.random()-.5)*100/PX,camera.y+150/PX,r,m,
    COLORS[Math.floor(Math.random()*COLORS.length)],+$("bounce").value,+$("friction").value);
  if(staticMode)setBodyStatic(b,true); bodies.push(b);selected=b;
}*/
/*function addBox(w,h,m) {
  selectedRope=null;
  const b=makeBox(camera.x+(Math.random()-.5)*100/PX,camera.y+150/PX,w,h,m,
    COLORS[Math.floor(Math.random()*COLORS.length)],(Math.random()-.5)*.25,+$("bounce").value,+$("friction").value);
  if(staticMode)setBodyStatic(b,true); bodies.push(b); selected=b;
}*/
/*function reset() {
  bodies=[]; ropes=[]; staticColliders=[];staticBVH=null;staticBVHDirty=true;dynamicSpatialHash.clear();dynamicBodiesSnapshot=[];contactCache.clear();nextStaticId=1; nextId=1; nextRopeId=1; selected=null; selectedRope=null; ropeCreation=null; contactCache.clear();
  bodies.push(makeBox(300/PX,-510/PX,110/PX,90/PX,7,COLORS[0],.08));
  bodies.push(makeBox(405/PX,-510/PX,100/PX,65/PX,5,COLORS[1],-.12));
  bodies.push(makeBox(350/PX,-390/PX,90/PX,90/PX,5,COLORS[2],.1));
  bodies.push(makeBox(475/PX,-265/PX,70/PX,115/PX,6,COLORS[3],.22));
  bodies.push(makeBox(220/PX,-205/PX,105/PX,65/PX,5,COLORS[4],-.1));
  bodies.push(makeCircle(560/PX,-170/PX,38/PX,4,COLORS[5]));
  camera={x:400/PX,y:-240/PX,zoom:1}; accumulator=0; debugCells.clear();
}*/

function localToWorld(b, p) {
    const c = Math.cos(b.angle), s = Math.sin(b.angle);
    return { x: b.x + p.x * c - p.y * s, y: b.y + p.x * s + p.y * c };
}
function worldToLocal(b, p) {
    const dx = p.x - b.x, dy = p.y - b.y, c = Math.cos(b.angle), s = Math.sin(b.angle);
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
}
function getColliders(b) {
    if (b.type !== "compound") return [b];
    return b.parts.map((part, index) => ({
        id: b.id, type: "box", x: localToWorld(b, { x: part.x, y: part.y }).x,
        y: localToWorld(b, { x: part.x, y: part.y }).y, w: part.w, h: part.h,
        angle: b.angle, _parent: b, _partIndex: index,
        collisionLayer: normalizeCollisionBits(part.collisionLayer, b.collisionLayer),
        collisionMask: normalizeCollisionBits(part.collisionMask, b.collisionMask),
        restitution: b.restitution, friction: b.friction
    }));
}
function vertices(b) {
    if (b.type === "circle") return [];

    return [
        localToWorld(b, { x: -b.w / 2, y: -b.h / 2 }),
        localToWorld(b, { x: b.w / 2, y: -b.h / 2 }),
        localToWorld(b, { x: b.w / 2, y: b.h / 2 }),
        localToWorld(b, { x: -b.w / 2, y: b.h / 2 })
    ];
}
function axes(b) {
    const c = Math.cos(b.angle), s = Math.sin(b.angle);
    return [{ x: c, y: s }, { x: -s, y: c }];
}
function project(points, axis) {
    let min = dot(points[0], axis), max = min;
    for (let i = 1; i < points.length; i++) {
        const p = dot(points[i], axis); min = Math.min(min, p); max = Math.max(max, p);
    }
    return { min, max };
}
function support(b, dir) {
    const vs = vertices(b);
    let best = vs[0], bestDot = dot(best, dir);
    for (let i = 1; i < 4; i++) { const d = dot(vs[i], dir); if (d > bestDot) { bestDot = d; best = vs[i]; } }
    return best;
}
function clipSegmentToFace(p1, p2, center, tangent, halfLength) {
    const d = sub(p2, p1), s1 = dot(sub(p1, center), tangent), sd = dot(d, tangent);
    let lo = 0, hi = 1;
    if (Math.abs(sd) < 1e-9) {
        if (s1 < -halfLength || s1 > halfLength) return [];
    } else {
        let t1 = (-halfLength - s1) / sd, t2 = (halfLength - s1) / sd;
        if (t1 > t2) [t1, t2] = [t2, t1];
        lo = Math.max(lo, t1); hi = Math.min(hi, t2);
        if (lo > hi) return [];
    }
    return [add(p1, mul(d, lo)), add(p1, mul(d, hi))].filter((p, i, arr) => i === 0 || length(sub(p, arr[0])) > 1e-6);
}
function buildBoxManifold(a, b, normal, refBody, refAxisIndex) {
    const incBody = refBody === a ? b : a;
    const refAxes = axes(refBody), incAxes = axes(incBody);
    let refOut = refAxes[refAxisIndex];
    if (dot(refOut, refBody === a ? normal : mul(normal, -1)) < 0) refOut = mul(refOut, -1);
    const refTangent = refAxes[1 - refAxisIndex];
    const refExtent = refAxisIndex === 0 ? refBody.w / 2 : refBody.h / 2;
    const tangentExtent = refAxisIndex === 0 ? refBody.h / 2 : refBody.w / 2;
    const faceCenter = add({ x: refBody.x, y: refBody.y }, mul(refOut, refExtent));
    const incidentAxisIndex = Math.abs(dot(incAxes[0], refOut)) > Math.abs(dot(incAxes[1], refOut)) ? 0 : 1;
    let incOut = incAxes[incidentAxisIndex];
    if (dot(incOut, refOut) > 0) incOut = mul(incOut, -1);
    const incExtent = incidentAxisIndex === 0 ? incBody.w / 2 : incBody.h / 2;
    const incTangent = incAxes[1 - incidentAxisIndex];
    const incTangentExtent = incidentAxisIndex === 0 ? incBody.h / 2 : incBody.w / 2;
    const incCenter = add({ x: incBody.x, y: incBody.y }, mul(incOut, incExtent));
    const p1 = add(incCenter, mul(incTangent, -incTangentExtent));
    const p2 = add(incCenter, mul(incTangent, incTangentExtent));
    const clipped = clipSegmentToFace(p1, p2, faceCenter, refTangent, tangentExtent);
    const points = [];
    for (const p of clipped) {
        const separation = dot(sub(p, faceCenter), refOut);
        if (separation <= 0.5 / PX) points.push({ p: sub(p, mul(refOut, separation * .5)), penetration: Math.max(0, -separation), normalImpulse: 0, tangentImpulse: 0 });
    }
    if (points.length === 0) {
        const sa = support(a, normal), sb = support(b, mul(normal, -1));
        points.push({ p: mul(add(sa, sb), .5), penetration: 0, normalImpulse: 0, tangentImpulse: 0 });
    }
    return points;
}
function collideCircleCircle(a, b) {
    const delta = sub({ x: b.x, y: b.y }, { x: a.x, y: a.y }), dist = length(delta), sum = a.radius + b.radius;
    if (dist >= sum) return null;
    const normal = dist > 1e-8 ? mul(delta, 1 / dist) : { x: 1, y: 0 };
    const pa = add({ x: a.x, y: a.y }, mul(normal, a.radius));
    const pb = sub({ x: b.x, y: b.y }, mul(normal, b.radius));
    return { a, b, normal, penetration: sum - dist, points: [{ p: mul(add(pa, pb), .5), penetration: sum - dist, normalImpulse: 0, tangentImpulse: 0 }] };
}
function collideCircleBox(circle, box) {
    const local = worldToLocal(box, { x: circle.x, y: circle.y });
    const closest = { x: clamp(local.x, -box.w / 2, box.w / 2), y: clamp(local.y, -box.h / 2, box.h / 2) };
    let d = sub(local, closest), dist = length(d), normalLocal, penetration;
    if (dist > 1e-8) {
        if (dist >= circle.radius) return null;
        normalLocal = mul(d, 1 / dist); penetration = circle.radius - dist;
    } else {
        const dx = box.w / 2 - Math.abs(local.x), dy = box.h / 2 - Math.abs(local.y);
        if (dx < dy) { normalLocal = { x: local.x >= 0 ? 1 : -1, y: 0 }; penetration = circle.radius + dx; closest.x = local.x >= 0 ? box.w / 2 : -box.w / 2; closest.y = local.y; }
        else { normalLocal = { x: 0, y: local.y >= 0 ? 1 : -1 }; penetration = circle.radius + dy; closest.x = local.x; closest.y = local.y >= 0 ? box.h / 2 : -box.h / 2; }
    }
    const c = Math.cos(box.angle), s = Math.sin(box.angle);
    const normalBox = { x: normalLocal.x * c - normalLocal.y * s, y: normalLocal.x * s + normalLocal.y * c };
    const normal = mul(normalBox, -1); // manifold normal points from first body to second
    const pBox = localToWorld(box, closest);
    const pCircle = sub({ x: circle.x, y: circle.y }, mul(normalBox, circle.radius));
    return { a: circle, b: box, normal, penetration, points: [{ p: mul(add(pBox, pCircle), .5), penetration, normalImpulse: 0, tangentImpulse: 0 }] };
}
function collidePair(a, b) {
    if (a.type === "circle" && b.type === "circle") return collideCircleCircle(a, b);
    if (a.type === "circle") return collideCircleBox(a, b);
    if (b.type === "circle") {
        const c = collideCircleBox(b, a);
        if (c) { [c.a, c.b] = [a, b]; c.normal = mul(c.normal, -1); }
        return c;
    }
    return collideBoxes(a, b);
}
function collideBoxes(a, b) {
    const state = [a.x, a.y, a.w, a.h, a.angle, b.x, b.y, b.w, b.h, b.angle];
    if (!state.every(Number.isFinite) || a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return null;
    const va = vertices(a), vb = vertices(b);
    let minOverlap = Infinity, normal = null, refBody = null, refAxisIndex = 0;
    const candidates = [{ body: a, axes: axes(a) }, { body: b, axes: axes(b) }];
    for (const candidate of candidates) {
        for (let i = 0; i < 2; i++) {
            const axis = candidate.axes[i], pa = project(va, axis), pb = project(vb, axis);
            const overlap = Math.min(pa.max, pb.max) - Math.max(pa.min, pb.min);
            if (!Number.isFinite(overlap) || overlap <= 0) return null;
            if (overlap < minOverlap) {
                minOverlap = overlap;
                normal = dot({ x: b.x - a.x, y: b.y - a.y }, axis) < 0 ? mul(axis, -1) : axis;
                refBody = candidate.body; refAxisIndex = i;
            }
        }
    }
    if (!normal || !Number.isFinite(minOverlap)) return null;
    return { a, b, normal, penetration: minOverlap, points: buildBoxManifold(a, b, normal, refBody, refAxisIndex) };
}

function collideGround(b) {
    if (b.type === "circle") {
        const depth = groundY - (b.y - b.radius);
        return depth > 0 ? [{
            a: b, b: null, normal: { x: 0, y: -1 }, penetration: depth,
            points: [{ p: { x: b.x, y: groundY }, penetration: depth, normalImpulse: 0, tangentImpulse: 0 }]
        }] : [];
    }
    const points = [];
    for (const p of vertices(b)) {
        const depth = groundY - p.y;
        if (depth > 0) points.push({ p: { x: p.x, y: groundY }, penetration: depth, normalImpulse: 0, tangentImpulse: 0 });
    }
    return points.length ? [{ a: b, b: null, normal: { x: 0, y: -1 }, penetration: Math.max(...points.map(p => p.penetration)), points }] : [];
}
function velocityAt(b, r) {
    if (!b) return { x: 0, y: 0 };
    return { x: b.vx - b.omega * r.y, y: b.vy + b.omega * r.x };
}
function applyImpulse(b, impulse, r, sign) {
    if (!b) return;
    b.vx += impulse.x * b.invMass * sign;
    b.vy += impulse.y * b.invMass * sign;
    b.omega += cross(r, impulse) * b.invInertia * sign;
}

function prepareContact(c) {
    const { a, b, normal } = c;
    for (const cp of c.points) {
        cp.ra = sub(cp.p, { x: a.x, y: a.y });
        cp.rb = b ? sub(cp.p, { x: b.x, y: b.y }) : { x: 0, y: 0 };
        const rv = sub(velocityAt(b, cp.rb), velocityAt(a, cp.ra));
        const vn = dot(rv, normal);
        cp.restitution = vn < -RESTITUTION_VELOCITY_THRESHOLD ? Math.max(a.restitution, b ? b.restitution : a.restitution) : 0;
        // Capture the desired separating speed from the pre-solve impact velocity.
        // It must remain fixed through all sequential-impulse iterations.
        cp.restitutionVelocity = cp.restitution > 0 ? -cp.restitution * vn : 0;
    }
}
function solveVelocity(c) {
    const a = c.a, b = c.b, n = c.normal;
    const invMass = a.invMass + (b ? b.invMass : 0);
    const tangent = { x: -n.y, y: n.x };
    for (const cp of c.points) {
        let rv = sub(velocityAt(b, cp.rb), velocityAt(a, cp.ra));
        const vn = dot(rv, n);
        const rnA = cross(cp.ra, n), rnB = b ? cross(cp.rb, n) : 0;
        const denom = invMass + rnA * rnA * a.invInertia + rnB * rnB * (b ? b.invInertia : 0);
        if (denom <= 1e-12) continue;
        let lambda = (cp.restitutionVelocity - vn) / denom;
        const oldN = cp.normalImpulse;
        cp.normalImpulse = Math.max(0, oldN + lambda);
        lambda = cp.normalImpulse - oldN;
        const impulse = mul(n, lambda);
        applyImpulse(a, impulse, cp.ra, -1);
        applyImpulse(b, impulse, cp.rb, 1);
        rv = sub(velocityAt(b, cp.rb), velocityAt(a, cp.ra));
        const rtA = cross(cp.ra, tangent), rtB = b ? cross(cp.rb, tangent) : 0;
        const td = invMass + rtA * rtA * a.invInertia + rtB * rtB * (b ? b.invInertia : 0);
        if (td <= 1e-12) continue;
        let jt = -dot(rv, tangent) / td;
        const mu = Math.sqrt(a.friction * (b ? b.friction : a.friction));
        const maxF = mu * cp.normalImpulse, oldT = cp.tangentImpulse;
        cp.tangentImpulse = clamp(oldT + jt, -maxF, maxF);
        jt = cp.tangentImpulse - oldT;
        const frictionImpulse = mul(tangent, jt);
        applyImpulse(a, frictionImpulse, cp.ra, -1);
        applyImpulse(b, frictionImpulse, cp.rb, 1);
    }
}
function solvePosition(c) {
    const a = c.a, b = c.b, n = c.normal;
    for (const cp of c.points) {
        const ra = sub(cp.p, { x: a.x, y: a.y });
        const rb = b ? sub(cp.p, { x: b.x, y: b.y }) : { x: 0, y: 0 };
        const rnA = cross(ra, n), rnB = b ? cross(rb, n) : 0;
        const invMass = a.invMass + (b ? b.invMass : 0);
        const denom = invMass + rnA * rnA * a.invInertia + rnB * rnB * (b ? b.invInertia : 0);
        const depth = cp.penetration ?? c.penetration;
        const slop = .1 / PX;
        if (denom <= 1e-12 || depth <= slop) continue;
        const lambda = .35 * (depth - slop) / denom;
        const correction = mul(n, lambda);
        a.x -= correction.x * a.invMass; a.y -= correction.y * a.invMass;
        a.angle -= cross(ra, correction) * a.invInertia;
        if (b) {
            b.x += correction.x * b.invMass; b.y += correction.y * b.invMass;
            b.angle += cross(rb, correction) * b.invInertia;
        }
    }
}
// Broad phase: spatial hash. Each rotated rectangle is inserted into every
// grid cell touched by its world-space AABB. Candidate pairs are deduplicated
// because two objects may share several cells.
function getAABB(b) {
    if (b.type === "compound") {
        const c = Math.abs(Math.cos(b.angle)), s = Math.abs(Math.sin(b.angle));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const part of b.parts) {
            const center = localToWorld(b, part), ex = c * part.w * .5 + s * part.h * .5, ey = s * part.w * .5 + c * part.h * .5;
            minX = Math.min(minX, center.x - ex); maxX = Math.max(maxX, center.x + ex);
            minY = Math.min(minY, center.y - ey); maxY = Math.max(maxY, center.y + ey);
        }
        return { minX, maxX, minY, maxY };
    }
    if (b.type === "circle") return { minX: b.x - b.radius, maxX: b.x + b.radius, minY: b.y - b.radius, maxY: b.y + b.radius };
    const c = Math.abs(Math.cos(b.angle)), s = Math.abs(Math.sin(b.angle));
    const ex = c * b.w * .5 + s * b.h * .5;
    const ey = s * b.w * .5 + c * b.h * .5;
    return { minX: b.x - ex, maxX: b.x + ex, minY: b.y - ey, maxY: b.y + ey };
}
function overlapsAABB(a, b) {
    return !(a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY);
}
function unionAABB(a, b) {
    return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
}
function staticShapes(entity) {
    if (entity.type != "compound") return [entity];
    return getColliders(entity);
}
function buildStaticBVH() {
    const entries = [];
    for (const body of bodies) if (body.isStatic) {
        const shapes = getColliders(body);
        for (let i = 0; i < shapes.length; i++)entries.push({ shape: shapes[i], owner: body, aabb: getAABB(shapes[i]), key: `body${body.id}:${i}` });
    }
    for (const entity of staticColliders) {
        const shapes = staticShapes(entity);
        for (let i = 0; i < shapes.length; i++)entries.push({ shape: shapes[i], owner: entity, aabb: getAABB(shapes[i]), key: `static${entity.id}:${i}` });
    }
    function build(items) {
        if (!items.length) return null;
        let bounds = items[0].aabb;
        for (let i = 1; i < items.length; i++)bounds = unionAABB(bounds, items[i].aabb);
        if (items.length <= 4) return { aabb: bounds, entries: items, left: null, right: null };
        const axis = (bounds.maxX - bounds.minX) >= (bounds.maxY - bounds.minY) ? "x" : "y";
        items.sort((a, b) => ((a.aabb[`min${axis.toUpperCase()}`] + a.aabb[`max${axis.toUpperCase()}`]) - (b.aabb[`min${axis.toUpperCase()}`] + b.aabb[`max${axis.toUpperCase()}`])));
        const mid = items.length >> 1;
        return { aabb: bounds, entries: null, left: build(items.slice(0, mid)), right: build(items.slice(mid)) };
    }
    staticBVH = build(entries); staticBVHDirty = false;
}
function queryStaticBVH(aabb, out) {
    if (!staticBVH) return out;
    const stack = [staticBVH];
    while (stack.length) {
        const node = stack.pop();
        if (!overlapsAABB(aabb, node.aabb)) continue;
        if (node.entries) {
            for (const entry of node.entries) if (overlapsAABB(aabb, entry.aabb)) out.push(entry);
        } else { if (node.left) stack.push(node.left); if (node.right) stack.push(node.right); }
    }
    return out;
}
// Exact point test in a shape's local coordinate space. Compound rigid bodies
// are tested part-by-part so empty gaps inside their aggregate AABB do not hit.
function shapeContainsPoint(shape, point, epsilon = 1e-8, layerMask = COLLISION_MASK_ALL) {
    const local = worldToLocal(shape, point);
    if (shape.type === "compound") {
        for (const part of shape.parts) {
            const partLayer = normalizeCollisionBits(part.collisionLayer, shape.collisionLayer);
            if ((partLayer & layerMask) === 0) continue;
            if (Math.abs(local.x - part.x) <= part.w * .5 + epsilon &&
                Math.abs(local.y - part.y) <= part.h * .5 + epsilon) return true;
        }
        return false;
    }
    if ((normalizeCollisionBits(shape.collisionLayer, COLLISION_LAYER_DEFAULT) & layerMask) === 0) return false;
    if (shape.type === "circle") {
        const r = shape.radius + epsilon;
        return local.x * local.x + local.y * local.y <= r * r;
    }
    return Math.abs(local.x) <= shape.w * .5 + epsilon &&
        Math.abs(local.y) <= shape.h * .5 + epsilon;
}
function queryPoint(point, options = {}) {
    const x = Number(point?.x), y = Number(point?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new TypeError("queryPoint requires a finite world-space point { x, y }.");

    const includeStatic = options.includeStatic !== false;
    const includeDynamic = options.includeDynamic !== false;
    const includeKinematic = options.includeKinematic !== false;
    const firstOnly = options.firstOnly === true;
    const epsilon = Math.max(0, Number.isFinite(options.epsilon) ? options.epsilon : 1e-8);
    const layerMask = normalizeCollisionBits(options.layerMask, COLLISION_MASK_ALL);
    const pointAABB = { minX: x - epsilon, maxX: x + epsilon, minY: y - epsilon, maxY: y + epsilon };
    const hits = new Set();

    // The dynamic spatial hash is rebuilt during simulation substeps and can
    // be stale between them. Point queries are infrequent, so scan live body
    // AABBs here to guarantee correct results at the exact current positions.
    if (includeDynamic || includeKinematic) {
        for (const body of bodies) {
            if (body.isStatic || (body.isKinematic ? !includeKinematic : !includeDynamic)) continue;
            if (!body.collisionsEnabled || !overlapsAABB(pointAABB, getAABB(body))) continue;
            if (shapeContainsPoint(body, { x, y }, epsilon, layerMask)) hits.add(body);
        }
    }

    if (includeStatic) {
        if (staticBVHDirty) buildStaticBVH();
        const entries = queryStaticBVH(pointAABB, []);
        for (const entry of entries) {
            if (entry.owner?.collisionsEnabled === false) continue;
            if (shapeContainsPoint(entry.shape, { x, y }, epsilon, layerMask)) hits.add(entry.owner);
        }
    }

    // Return bodies in reverse creation order (last-created first), which is
    // a useful default for picking overlapping game objects. Static colliders
    // follow rigid bodies because they are maintained in a separate collection.
    const result = [];
    for (let i = bodies.length - 1; i >= 0; i--) if (hits.has(bodies[i])) result.push(bodies[i]);
    for (let i = staticColliders.length - 1; i >= 0; i--) if (hits.has(staticColliders[i])) result.push(staticColliders[i]);
    return firstOnly ? (result[0] || null) : result;
}
function queryDynamicBodies(aabb, out = []) {
    if (!dynamicSpatialHash.size) return out;
    const minX = Math.floor(aabb.minX / GRID_CELL_SIZE), maxX = Math.floor(aabb.maxX / GRID_CELL_SIZE);
    const minY = Math.floor(aabb.minY / GRID_CELL_SIZE), maxY = Math.floor(aabb.maxY / GRID_CELL_SIZE);
    const seen = new Set();
    for (let cy = minY; cy <= maxY; cy++)for (let cx = minX; cx <= maxX; cx++) {
        const bucket = dynamicSpatialHash.get(cx + "," + cy);
        if (!bucket) continue;
        for (const index of bucket) if (!seen.has(index)) {
            seen.add(index); const body = dynamicBodiesSnapshot[index];
            if (body && overlapsAABB(aabb, getAABB(body))) out.push(body);
        }
    }
    return out;
}
// Tile terrain is queried directly from the game's authoritative tile map.
// Solid cells are greedily merged into temporary rectangles for this query only;
// no persistent terrain bodies/colliders or static-BVH entries are created.
function queryTileTerrain(aabb, tileCache = terrainTileStepCache, padding = null) {
    if (!tileTerrain) return [];
    const t = tileTerrain.tileSize, origin = tileTerrain.origin;
    const pad = padding == null ? t : Math.max(0, padding);
    const minTX = Math.floor((aabb.minX - pad - origin.x) / t);
    const maxTX = Math.floor((aabb.maxX + pad - origin.x) / t);
    const minTY = Math.floor((aabb.minY - pad - origin.y) / t);
    const maxTY = Math.floor((aabb.maxY + pad - origin.y) / t);
    const width = maxTX - minTX + 1, height = maxTY - minTY + 1;
    if (width <= 0 || height <= 0) return [];
    if (width * height > 200000) throw new RangeError("Tile terrain query exceeds 200,000 cells; use smaller rigid bodies or split oversized shapes.");
    const solid = new Uint8Array(width * height);
    const chunkInfoCache = terrainChunkInfoStepCache, chunkSize = tileTerrain.chunkSize;
    for (let y = 0; y < height; y++)for (let x = 0; x < width; x++) {
        const tx = minTX + x, ty = minTY + y, key = tx + "," + ty;
        let isSolid = tileCache.get(key);
        if (isSolid === undefined) {
            let skip = false;
            if (tileTerrain.getChunkInfo) {
                const cx = Math.floor(tx / chunkSize), cy = Math.floor(ty / chunkSize), ck = cx + "," + cy;
                let info = chunkInfoCache.get(ck);
                if (info === undefined) { info = tileTerrain.getChunkInfo(cx, cy) || null; chunkInfoCache.set(ck, info); }
                if (info && (info.solidCount === 0 || info.isEmpty === true)) skip = true;
            }
            if (skip) isSolid = false;
            else {
                const tile = tileTerrain.getTile(tx, ty);
                isSolid = !!tileTerrain.isSolid(tile, tx, ty);
            }
            tileCache.set(key, isSolid);
        }
        if (isSolid) solid[y * width + x] = 1;
    }
    // Greedy rectangle decomposition removes internal tile seams. The query
    // region is padded beyond the body's AABB so artificial query-boundary
    // edges cannot become contacts with the body.
    const used = new Uint8Array(width * height), rects = [];
    for (let y = 0; y < height; y++)for (let x = 0; x < width; x++) {
        const index = y * width + x;
        if (!solid[index] || used[index]) continue;
        let rw = 1;
        while (x + rw < width && solid[index + rw] && !used[index + rw]) rw++;
        let rh = 1, canGrow = true;
        while (y + rh < height && canGrow) {
            const row = (y + rh) * width;
            for (let dx = 0; dx < rw; dx++)if (!solid[row + x + dx] || used[row + x + dx]) { canGrow = false; break; }
            if (canGrow) rh++;
        }
        for (let dy = 0; dy < rh; dy++)for (let dx = 0; dx < rw; dx++)used[(y + dy) * width + x + dx] = 1;
        const tileX = minTX + x, tileY = minTY + y;
        rects.push({
            type: "box", x: origin.x + (tileX + rw * .5) * t, y: origin.y + (tileY + rh * .5) * t,
            w: rw * t, h: rh * t, angle: 0, friction: tileTerrain.friction,
            restitution: tileTerrain.restitution,
            tileX, tileY, tileW: rw, tileH: rh
        });
    }
    return rects;
}
function setTileTerrainProvider(options) {
    if (options == null) { tileTerrain = null; terrainTileStepCache.clear(); terrainChunkInfoStepCache.clear(); contactCache.clear(); for (const b of bodies) if (!b.isStatic) wakeBody(b); return; }
    if (typeof options.getTile !== "function") throw new TypeError("Tile terrain requires getTile(x, y).");
    const tileSize = Number(options.tileSize ?? 1);
    if (!Number.isFinite(tileSize) || tileSize <= 0) throw new TypeError("Tile terrain tileSize must be a positive number.");
    const origin = options.origin || { x: 0, y: 0 };
    tileTerrain = {
        getTile: options.getTile,
        isSolid: typeof options.isSolid === "function" ? options.isSolid : (tile => tile === true || (typeof tile === "number" ? tile !== 0 : !!tile && tile.solid !== false)),
        getChunkInfo: typeof options.getChunkInfo === "function" ? options.getChunkInfo : null,
        tileSize, origin: { x: Number(origin.x) || 0, y: Number(origin.y) || 0 },
        chunkSize: Math.max(1, Math.floor(Number(options.chunkSize) || 16)),
        friction: clamp(Number(options.friction ?? .9), 0, 3),
        restitution: clamp(Number(options.restitution ?? 0), 0, 1)
    };
    terrainContactBody.friction = tileTerrain.friction;
    terrainContactBody.restitution = tileTerrain.restitution;
    terrainTileStepCache.clear(); terrainChunkInfoStepCache.clear(); contactCache.clear();
    for (const b of bodies) if (!b.isStatic) wakeBody(b);
}
function notifyTileTerrainChanged(change = {}) {
    if (!tileTerrain) return;
    const x = Number(change.x ?? change.minX), y = Number(change.y ?? change.minY);
    const maxX = Number(change.maxX ?? (x + Math.max(1, Number(change.width) || 1)));
    const maxY = Number(change.maxY ?? (y + Math.max(1, Number(change.height) || 1)));
    if (![x, y, maxX, maxY].every(Number.isFinite)) throw new TypeError("Terrain change requires finite tile coordinates and bounds.");
    const t = tileTerrain.tileSize, o = tileTerrain.origin;
    const wakeMargin = t * .1;
    const changedAABB = { minX: o.x + x * t - wakeMargin, minY: o.y + y * t - wakeMargin, maxX: o.x + maxX * t + wakeMargin, maxY: o.y + maxY * t + wakeMargin };
    terrainTileStepCache.clear(); terrainChunkInfoStepCache.clear();
    for (const body of bodies) if (!body.isStatic && overlapsAABB(getAABB(body), changedAABB)) wakeBody(body);
    // Contact keys encode the merged tile rectangle. Clear stale impulses after
    // edits so a newly-created surface cannot inherit an unrelated old impulse.
    contactCache.clear();
}

function collectContacts(phase = "velocity") {
    const contactStart = performance.now();
    if (staticBVHDirty) buildStaticBVH();
    const dynamicBodies = bodies.filter(b => !b.isStatic && b.collisionsEnabled);
    const cells = new Map(), aabbs = new Array(dynamicBodies.length);
    for (let i = 0; i < dynamicBodies.length; i++) {
        const b = dynamicBodies[i], aabb = getAABB(b); aabbs[i] = aabb;
        const minX = Math.floor(aabb.minX / GRID_CELL_SIZE), maxX = Math.floor(aabb.maxX / GRID_CELL_SIZE);
        const minY = Math.floor(aabb.minY / GRID_CELL_SIZE), maxY = Math.floor(aabb.maxY / GRID_CELL_SIZE);
        for (let cy = minY; cy <= maxY; cy++)for (let cx = minX; cx <= maxX; cx++) {
            const key = cx + "," + cy; let bucket = cells.get(key);
            if (!bucket) { bucket = []; cells.set(key, bucket); } bucket.push(i);
        }
    }
    dynamicSpatialHash = cells;
    dynamicBodiesSnapshot = dynamicBodies;
    const seen = new Set(), dynamicPairs = [];
    for (const bucket of cells.values()) for (let x = 0; x < bucket.length; x++)for (let y = x + 1; y < bucket.length; y++) {
        let i = bucket[x], j = bucket[y]; if (i > j) [i, j] = [j, i];
        const key = i * dynamicBodies.length + j; if (seen.has(key)) continue; seen.add(key);
        if (overlapsAABB(aabbs[i], aabbs[j])) dynamicPairs.push([i, j]);
    }
    const staticPairs = [];
    for (let i = 0; i < dynamicBodies.length; i++) {
        const candidates = queryStaticBVH(aabbs[i], []);
        for (const entry of candidates) staticPairs.push({ dynamicIndex: i, entry });
    }
    const tileCache = terrainTileStepCache, terrainPairs = [];
    if (tileTerrain) for (let i = 0; i < dynamicBodies.length; i++) {
        const rects = queryTileTerrain(aabbs[i], tileCache);
        if (rects.length) terrainPairs.push({ dynamicIndex: i, rects });
    }
    const broadphaseElapsed = performance.now() - contactStart;
    if (phase === "position") perf.broadphasePosition = smoothPerf(perf.broadphasePosition, broadphaseElapsed);
    else perf.broadphase = smoothPerf(perf.broadphase, broadphaseElapsed);
    debugCells = cells; perf.cells = cells.size;
    broadphasePairs = dynamicPairs.length + staticPairs.length + terrainPairs.reduce((n, p) => n + p.rects.length, 0);
    narrowphaseTests = 0;
    const narrowphaseStart = performance.now(), contacts = [];
    if (groundEnabled) for (const body of dynamicBodies) {
        const colliders = getColliders(body);
        for (let k = 0; k < colliders.length; k++) {
            if (!collisionFilterAllows(colliders[k], TERRAIN_COLLISION_FILTER)) continue;
            for (const c of collideGround(colliders[k])) {
                c.a = body; c.key = `dyn:${body.id}:${k}|ground:world`; contacts.push(c);
            }
        }
    }
    for (const [ia, ib] of dynamicPairs) {
        const bodyA = dynamicBodies[ia], bodyB = dynamicBodies[ib];
        const shapesA = getColliders(bodyA), shapesB = getColliders(bodyB);
        for (let a = 0; a < shapesA.length; a++)for (let b = 0; b < shapesB.length; b++) {
            if (!collisionFilterAllows(shapesA[a], shapesB[b])) continue;
            narrowphaseTests++; const c = collidePair(shapesA[a], shapesB[b]);
            if (c) { c.a = bodyA; c.b = bodyB; c.key = `dyn:${bodyA.id}:${a}|dyn:${bodyB.id}:${b}`; contacts.push(c); }
        }
    }
    for (const pair of staticPairs) {
        const body = dynamicBodies[pair.dynamicIndex], shapeA = getColliders(body), shapeB = pair.entry.shape;
        for (let ia = 0; ia < shapeA.length; ia++) {
            if (!collisionFilterAllows(shapeA[ia], shapeB)) continue;
            narrowphaseTests++; const c = collidePair(shapeA[ia], shapeB);
            if (c) { c.a = body; c.b = pair.entry.owner; c.key = `dyn:${body.id}:${ia}|static:${pair.entry.key}`; contacts.push(c); }
        }
    }
    for (const pair of terrainPairs) {
        const body = dynamicBodies[pair.dynamicIndex], shapeA = getColliders(body);
        for (let ia = 0; ia < shapeA.length; ia++) {
            if (!collisionFilterAllows(shapeA[ia], TERRAIN_COLLISION_FILTER)) continue;
            const shapeAABB = getAABB(shapeA[ia]);
            for (const tileRect of pair.rects) {
                const tileAABB = { minX: tileRect.x - tileRect.w * .5, minY: tileRect.y - tileRect.h * .5, maxX: tileRect.x + tileRect.w * .5, maxY: tileRect.y + tileRect.h * .5 };
                if (!overlapsAABB(shapeAABB, tileAABB)) continue;
                narrowphaseTests++;
                const c = collidePair(shapeA[ia], tileRect);
                if (c) {
                    c.a = body; c.b = terrainContactBody;
                    c.key = `dyn:${body.id}:${ia}|tile:${tileRect.tileX},${tileRect.tileY},${tileRect.tileW},${tileRect.tileH}`;
                    contacts.push(c);
                }
            }
        }
    }
    const narrowphaseElapsed = performance.now() - narrowphaseStart;
    if (phase === "position") perf.narrowphasePosition = smoothPerf(perf.narrowphasePosition, narrowphaseElapsed);
    else perf.narrowphase = smoothPerf(perf.narrowphase, narrowphaseElapsed);
    // Wake sleeping dynamic bodies when contacted by an awake dynamic body.
    for (let pass = 0; pass < dynamicBodies.length; pass++) {
        let changed = false;
        for (const c of contacts) if (c.b && !c.b.isStatic && (!c.a.sleeping || !c.b.sleeping)) {
            if (c.a.sleeping) { wakeBody(c.a); changed = true; }
            if (c.b.sleeping) { wakeBody(c.b); changed = true; }
        }
        if (!changed) break;
    }
    const activeKeys = new Set();
    for (const c of contacts) {
        const key = c.key || (c.b ? `${c.a.id}:${c.b.id}` : `${c.a.id}:ground`); activeKeys.add(key);
        const old = contactCache.get(key);
        if (old) for (const cp of c.points) {
            let best = null, bestD = (18 / PX) * (18 / PX);
            for (const op of old.points) { const d = dot(sub(cp.p, op.p), sub(cp.p, op.p)); if (d < bestD) { bestD = d; best = op; } }
            if (best) {
                // Reproject the cached world-space impulse onto this step's contact basis.
                const oldN = best.normal || c.normal;
                const oldT = { x: -oldN.y, y: oldN.x };
                const impulse = add(mul(oldN, best.normalImpulse), mul(oldT, best.tangentImpulse));
                const tangent = { x: -c.normal.y, y: c.normal.x };
                cp.normalImpulse = Math.max(0, dot(impulse, c.normal));
                cp.tangentImpulse = dot(impulse, tangent);
            }
        }
    }
    for (const key of contactCache.keys()) if (!activeKeys.has(key)) contactCache.delete(key);
    perf.contacts = smoothPerf(perf.contacts, performance.now() - contactStart);
    return contacts;
}

// XPBD ropes. Each rope is a chain of Verlet-integrated particles with
// compliant distance constraints and two body-local attachment constraints.
const ROPE_PARTICLE_SPACING = 18 / PX;
const ROPE_PARTICLE_RADIUS = 3.2 / PX;
const ROPE_ITERATIONS = 10;
const ROPE_COMPLIANCE = 0.000002;
const ROPE_ANCHOR_COMPLIANCE = 0.000000001;
// Guardrails for rigid-body motion caused by positional rope projections.
// These are deliberately generous relative to the sandbox's world scale.
const ROPE_MAX_BODY_CORRECTION = 8 / PX;
const ROPE_MAX_ANGLE_CORRECTION = 0.12;
const ROPE_MAX_LINEAR_SPEED = 600 / PX;
const ROPE_MAX_ANGULAR_SPEED = 6;

function getSurfacePoint(body, worldPoint) {
    const local = worldToLocal(body, worldPoint);
    if (body.type === "circle") {
        const n = length(local) > 1e-8 ? normalize(local) : { x: 1, y: 0 };
        return localToWorld(body, mul(n, body.radius));
    }
    if (body.type === "box") {
        const q = { x: clamp(local.x, -body.w / 2, body.w / 2), y: clamp(local.y, -body.h / 2, body.h / 2) };
        if (Math.abs(local.x) <= body.w / 2 && Math.abs(local.y) <= body.h / 2) {
            const dx = body.w / 2 - Math.abs(local.x), dy = body.h / 2 - Math.abs(local.y);
            if (dx < dy) q.x = local.x >= 0 ? body.w / 2 : -body.w / 2;
            else q.y = local.y >= 0 ? body.h / 2 : -body.h / 2;
        }
        return localToWorld(body, q);
    }
    let best = null, bestDistance = Infinity;
    for (const part of body.parts) {
        const q = { x: clamp(local.x, part.x - part.w / 2, part.x + part.w / 2), y: clamp(local.y, part.y - part.h / 2, part.y + part.h / 2) };
        if (local.x >= part.x - part.w / 2 && local.x <= part.x + part.w / 2 && local.y >= part.y - part.h / 2 && local.y <= part.y + part.h / 2) {
            const dx = part.w / 2 - Math.abs(local.x - part.x), dy = part.h / 2 - Math.abs(local.y - part.y);
            if (dx < dy) q.x = local.x >= part.x ? part.x + part.w / 2 : part.x - part.w / 2;
            else q.y = local.y >= part.y ? part.y + part.h / 2 : part.y - part.h / 2;
        }
        const d = length(sub(local, q));
        if (d < bestDistance) { bestDistance = d; best = q; }
    }
    return best ? localToWorld(body, best) : worldPoint;
}

function createRope(bodyA, worldA, bodyB, worldB, colorInner = '#fff2d0', colorOuter = '#d8b47a') {
    if (!bodyA || !bodyB || bodyA === bodyB) return false;
    const distance = length(sub(worldB, worldA));
    if (!Number.isFinite(distance) || distance < 8 / PX) return false;
    const totalLength = distance * 1.06;
    const segmentCount = clamp(Math.ceil(totalLength / ROPE_PARTICLE_SPACING), 5, 40);
    const particles = [];
    for (let i = 0; i <= segmentCount; i++) {
        const t = i / segmentCount;
        const point = add(worldA, mul(sub(worldB, worldA), t));
        point.y += Math.sin(Math.PI * t) * Math.min(24 / PX, distance * .045);
        particles.push({ x: point.x, y: point.y, px: point.x, py: point.y, invMass: 10 });
    }
    // Endpoints remain dynamic particles; hard XPBD anchors couple them to the
    // selected local points on the two rigid bodies, including body rotation.
    const rope = {
        id: nextRopeId++, particles, segmentLength: totalLength / segmentCount,
        compliance: ROPE_COMPLIANCE, anchorCompliance: ROPE_ANCHOR_COMPLIANCE,
        damping: .997, iterations: ROPE_ITERATIONS, radius: ROPE_PARTICLE_RADIUS,
        a: { body: bodyA, local: worldToLocal(bodyA, worldA) },
        b: { body: bodyB, local: worldToLocal(bodyB, worldB) },
        colorInner: colorInner,
        colorOuter: colorOuter,
    };
    ropes.push(rope);
    wakeBody(bodyA); wakeBody(bodyB);
    return true;
}
function solveRopeDistance(p1, p2, restLength, compliance, dt, state) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) return;
    const nx = dx / dist, ny = dy / dist, C = dist - restLength;
    const alpha = compliance / (dt * dt);
    const w = p1.invMass + p2.invMass;
    if (w + alpha <= 1e-12) return;
    const dl = (-C - alpha * state.lambda) / (w + alpha);
    state.lambda += dl;
    p1.x -= p1.invMass * nx * dl; p1.y -= p1.invMass * ny * dl;
    p2.x += p2.invMass * nx * dl; p2.y += p2.invMass * ny * dl;
}
function solveRopeAnchor(p, attachment, axis, dt, compliance, state) {
    const body = attachment.body;
    if (!body) return;
    const anchor = localToWorld(body, attachment.local);
    const rx = anchor.x - body.x, ry = anchor.y - body.y;
    const C = (p.x - anchor.x) * axis.x + (p.y - anchor.y) * axis.y;
    // Gradients: particle +axis; body translation -axis; body rotation -r×axis.
    const angular = -cross({ x: rx, y: ry }, axis);
    const w = p.invMass + body.invMass + angular * angular * body.invInertia;
    const alpha = compliance / (dt * dt);
    if (w + alpha <= 1e-12) return;
    const dl = (-C - alpha * state.lambda) / (w + alpha);
    state.lambda += dl;
    p.x += p.invMass * axis.x * dl; p.y += p.invMass * axis.y * dl;
    body.x -= body.invMass * axis.x * dl;
    body.y -= body.invMass * axis.y * dl;
    // The body's angular gradient is `angular`; apply the XPBD correction
    // in that gradient's direction. The previous minus sign made the anchor
    // constraint increase rotational error and could inject explosive spin.
    body.angle += body.invInertia * angular * dl;
}
function collideRopeParticleWithBody(p, body, radius, movedBodies) {
    if (!movedBodies.has(body)) movedBodies.set(body, { x: body.x, y: body.y, angle: body.angle });
    const colliders = getColliders(body);
    for (const shape of colliders) {
        let normal = null, penetration = 0, contactPoint = null;
        if (shape.type === "circle") {
            const d = sub({ x: p.x, y: p.y }, { x: shape.x, y: shape.y }), dist = length(d), sum = radius + shape.radius;
            if (dist >= sum) continue;
            normal = dist > 1e-8 ? mul(d, 1 / dist) : { x: 0, y: -1 };
            penetration = sum - dist;
            contactPoint = add({ x: shape.x, y: shape.y }, mul(normal, shape.radius));
        } else {
            const local = worldToLocal(shape, { x: p.x, y: p.y });
            const closest = { x: clamp(local.x, -shape.w / 2, shape.w / 2), y: clamp(local.y, -shape.h / 2, shape.h / 2) };
            let d = sub(local, closest), dist = length(d), nLocal;
            if (dist > 1e-8) {
                if (dist >= radius) continue;
                nLocal = mul(d, 1 / dist); penetration = radius - dist;
            } else {
                const dx = shape.w / 2 - Math.abs(local.x), dy = shape.h / 2 - Math.abs(local.y);
                if (dx < dy) { nLocal = { x: local.x >= 0 ? 1 : -1, y: 0 }; penetration = radius + dx; closest.x = local.x >= 0 ? shape.w / 2 : -shape.w / 2; closest.y = local.y; }
                else { nLocal = { x: 0, y: local.y >= 0 ? 1 : -1 }; penetration = radius + dy; closest.x = local.x; closest.y = local.y >= 0 ? shape.h / 2 : -shape.h / 2; }
            }
            const c = Math.cos(shape.angle), s = Math.sin(shape.angle);
            normal = { x: nLocal.x * c - nLocal.y * s, y: nLocal.x * s + nLocal.y * c };
            contactPoint = localToWorld(shape, closest);
        }
        const r = sub(contactPoint, { x: body.x, y: body.y });
        const rn = cross(r, normal);
        const w = p.invMass + body.invMass + rn * rn * body.invInertia;
        if (w <= 1e-12) continue;
        const correction = penetration / w;
        p.x += normal.x * correction * p.invMass;
        p.y += normal.y * correction * p.invMass;
        body.x -= normal.x * correction * body.invMass;
        body.y -= normal.y * correction * body.invMass;
        body.angle -= rn * correction * body.invInertia;
    }
}
function collideRopeParticleWithTileRect(p, rect, radius) {
    const left = rect.x - rect.w * .5, right = rect.x + rect.w * .5;
    const bottom = rect.y - rect.h * .5, top = rect.y + rect.h * .5;
    const qx = clamp(p.x, left, right), qy = clamp(p.y, bottom, top);
    let dx = p.x - qx, dy = p.y - qy, dist = Math.hypot(dx, dy), nx, ny, penetration;
    if (dist > 1e-8) {
        if (dist >= radius) return;
        nx = dx / dist; ny = dy / dist; penetration = radius - dist;
    } else {
        const dl = p.x - left, dr = right - p.x, db = p.y - bottom, dt = top - p.y;
        const m = Math.min(dl, dr, db, dt);
        if (m === dl) { nx = -1; ny = 0; } else if (m === dr) { nx = 1; ny = 0; } else if (m === db) { nx = 0; ny = -1; } else { nx = 0; ny = 1; }
        penetration = radius + m;
    }
    p.x += nx * penetration; p.y += ny * penetration;
}

function simulateRopes(dt) {
    const ropeStart = performance.now();
    if (!ropes.length) { perf.ropes = smoothPerf(perf.ropes, 0); return; }
    const movedBodies = new Map();
    for (const rope of ropes) {
        if (!rope.a.body || !rope.b.body) continue;
        for (const attachment of [rope.a, rope.b]) {
            const b = attachment.body;
            if (!movedBodies.has(b)) movedBodies.set(b, { x: b.x, y: b.y, angle: b.angle });
        }
        const ps = rope.particles;
        for (let i = 1; i < ps.length - 1; i++) {
            const p = ps[i], vx = (p.x - p.px) * rope.damping, vy = (p.y - p.py) * rope.damping;
            p.px = p.x; p.py = p.y;
            p.x += vx; p.y += vy + gravity.y * dt * dt;
        }
        // Lambda values are per-substep and accumulated over solver iterations.
        const distanceStates = Array.from({ length: ps.length - 1 }, () => ({ lambda: 0 }));
        const anchorStates = [{ x: { lambda: 0 }, y: { lambda: 0 } }, { x: { lambda: 0 }, y: { lambda: 0 } }];
        for (let iteration = 0; iteration < rope.iterations; iteration++) {
            for (let i = 0; i < ps.length - 1; i++)
                solveRopeDistance(ps[i], ps[i + 1], rope.segmentLength, rope.compliance, dt, distanceStates[i]);
            const first = ps[0], last = ps[ps.length - 1];
            solveRopeAnchor(first, rope.a, { x: 1, y: 0 }, dt, rope.anchorCompliance, anchorStates[0].x);
            solveRopeAnchor(first, rope.a, { x: 0, y: 1 }, dt, rope.anchorCompliance, anchorStates[0].y);
            solveRopeAnchor(last, rope.b, { x: 1, y: 0 }, dt, rope.anchorCompliance, anchorStates[1].x);
            solveRopeAnchor(last, rope.b, { x: 0, y: 1 }, dt, rope.anchorCompliance, anchorStates[1].y);
            // Rope particle vs ground and rigid bodies. Ignore only the immediate
            // endpoint neighborhoods on their own anchor bodies to avoid fighting
            // the attachment constraint at the exact connection point.
            for (let i = 1; i < ps.length - 1; i++) {
                const p = ps[i];
                if (groundEnabled && p.y - rope.radius < groundY) p.y = groundY + rope.radius;
                const particleAABB = { minX: p.x - rope.radius, minY: p.y - rope.radius, maxX: p.x + rope.radius, maxY: p.y + rope.radius };
                for (const body of queryDynamicBodies(particleAABB, [])) {
                    if (!body.collideWithRopes) continue;

                    // Ignore the immediate attachment neighborhood so a rope endpoint
                    // placed on a surface is not pushed off its own anchor body.
                    if (body === rope.a.body && i <= 2) continue;
                    if (body === rope.b.body && i >= ps.length - 3) continue;
                    collideRopeParticleWithBody(p, body, rope.radius, movedBodies);
                }
                const staticOwners = new Set();
                for (const entry of queryStaticBVH(particleAABB, [])) staticOwners.add(entry.owner);
                for (const owner of staticOwners) collideRopeParticleWithBody(p, owner, rope.radius, movedBodies);
                if (tileTerrain) {
                    const tileRects = queryTileTerrain(particleAABB, terrainTileStepCache, tileTerrain.tileSize);
                    for (const rect of tileRects) collideRopeParticleWithTileRect(p, rect, rope.radius);
                }
            }
        }
        // Reconstruct particle velocities from corrected positions for next step.
        for (const p of ps) {
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { p.x = p.px; p.y = p.py; }
        }
    }
    // Positional XPBD corrections impart equal-and-opposite motion to attached
    // rigid bodies. Convert those corrections into velocity for the next step.
    for (const [body, old] of movedBodies) {
        // Kinematic bodies are prescribed by gameplay and must not be displaced
        // by XPBD rope projection. Rotation-locked bodies likewise keep angle.
        if (body.isStatic || body.isKinematic) {
            body.x = old.x; body.y = old.y; body.angle = old.angle;
            continue;
        }
        let dx = body.x - old.x, dy = body.y - old.y, da = body.fixedRotation ? 0 : body.angle - old.angle;
        const translation = Math.hypot(dx, dy);
        // Limit a single projection step so an initially tangled/overstretched
        // rope cannot teleport a body. Keep the body's pose and velocity changes
        // consistent by deriving velocity from the clamped pose correction.
        if (translation > ROPE_MAX_BODY_CORRECTION) {
            const scale = ROPE_MAX_BODY_CORRECTION / translation;
            dx *= scale; dy *= scale;
        }
        da = clamp(da, -ROPE_MAX_ANGLE_CORRECTION, ROPE_MAX_ANGLE_CORRECTION);
        body.x = old.x + dx; body.y = old.y + dy; body.angle = body.fixedRotation ? old.angle : old.angle + da;
        if (body.fixedRotation) body.omega = 0;
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(da) > 1e-7) {
            body.vx = clamp(body.vx + dx / dt, -ROPE_MAX_LINEAR_SPEED, ROPE_MAX_LINEAR_SPEED);
            body.vy = clamp(body.vy + dy / dt, -ROPE_MAX_LINEAR_SPEED, ROPE_MAX_LINEAR_SPEED);
            body.omega = clamp(body.omega + da / dt, -ROPE_MAX_ANGULAR_SPEED, ROPE_MAX_ANGULAR_SPEED);
            wakeBody(body);
        }
    }
    perf.ropes = smoothPerf(perf.ropes, performance.now() - ropeStart);
}

// Contact normals point from A to B. Therefore A is supported when the
// normal points downward, while B is supported when it points upward.
// A 0.55 threshold accepts slopes up to roughly 57 degrees but rejects walls.
function updateGroundedFromContacts(contacts) {
    const MIN_SUPPORT_NORMAL_Y = 0.55;
    for (const contact of contacts) {
        if (contact.a && !contact.a.isStatic && !contact.a.isKinematic &&
            contact.normal.y <= -MIN_SUPPORT_NORMAL_Y) {
            contact.a.grounded = true;
        }
        if (contact.b && !contact.b.isStatic && !contact.b.isKinematic &&
            contact.normal.y >= MIN_SUPPORT_NORMAL_Y) {
            contact.b.grounded = true;
        }
    }
}

function simulateSubstep(dt) {
    // Grounding is derived from real solver contacts each substep, never from
    // velocity transitions. Reset first so a body cannot retain stale support.
    for (const b of bodies) b.grounded = false;

    // Tile data is authoritative but stable during a synchronous substep. Cache
    // queried cells/chunk metadata across velocity, position and rope passes.
    terrainTileStepCache.clear(); terrainChunkInfoStepCache.clear();
    for (const b of bodies) {
        // Recover gracefully if a bad pointer/input value ever enters the world.
        if (![b.x, b.y, b.angle, b.vx, b.vy, b.omega].every(Number.isFinite)) {
            b.x = RECOVERY_POSITION.x; b.y = RECOVERY_POSITION.y; b.angle = 0; b.vx = 0; b.vy = 0; b.omega = 0;
        }
        if (b.isStatic) continue;
        if (drag && drag.body === b) continue;
        if (b.isKinematic) {
            // Kinematic motion is prescribed by the game through velocity setters.
            // Forces, gravity, contacts and damping must never alter that motion.
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            if (!b.fixedRotation) b.angle += b.omega * dt;
            else b.omega = 0;
            continue;
        }
        if (b.sleeping) continue;
        b.vx += (gravity.x + b.forceX * b.invMass) * dt;
        b.vy += (gravity.y + b.forceY * b.invMass) * dt;
        if (!b.fixedRotation) b.omega += b.torque * b.invInertia * dt;
        else { b.omega = 0; b.torque = 0; }
        b.x += b.vx * dt; b.y += b.vy * dt;
        if (!b.fixedRotation) b.angle += b.omega * dt;
        // Mild air damping.
        b.vx *= .9995; b.vy *= .9995; b.omega *= .999;
    }
    let contacts = collectContacts();
    updateGroundedFromContacts(contacts);
    // A sleeping body in a fully sleeping/static contact island must remain
    // untouched: replaying cached impulses against a zeroed velocity can kick
    // it awake every frame. Any contact with an awake dynamic body was already
    // woken by collectContacts(), so these contacts are safe to omit.
    contacts = contacts.filter(c => !(c.a.sleeping && (!c.b || c.b.sleeping)));
    for (const c of contacts) prepareContact(c);
    const solverStart = performance.now();
    for (const c of contacts) for (const cp of c.points) {
        const impulse = add(mul(c.normal, cp.normalImpulse), mul({ x: -c.normal.y, y: c.normal.x }, cp.tangentImpulse));
        applyImpulse(c.a, impulse, cp.ra, -1); applyImpulse(c.b, impulse, cp.rb, 1);
    }
    for (let i = 0; i < SOLVER_ITERATIONS; i++)
        for (const c of contacts) solveVelocity(c);

    // Persist the impulses produced by THIS velocity solve before position
    // correction refreshes the contact manifolds. Otherwise the refreshed
    // contacts only carry last frame's cached impulses and overwrite the newly
    // solved values at the end of the substep.
    for (const c of contacts) {
        const key = c.key || (c.b ? `${c.a.id}:${c.b.id}` : `${c.a.id}:ground`);
        contactCache.set(key, { normal: { x: c.normal.x, y: c.normal.y }, points: c.points.map(p => ({ p: { x: p.p.x, y: p.p.y }, normalImpulse: p.normalImpulse, tangentImpulse: p.tangentImpulse, normal: { x: c.normal.x, y: c.normal.y } })) });
    }

    // Position correction is cheaper and uses a refreshed broad phase each pass.
    for (let i = 0; i < POSITION_ITERATIONS; i++) {
        contacts = collectContacts("position");
        updateGroundedFromContacts(contacts);
        contacts = contacts.filter(c => !(c.a.sleeping && (!c.b || c.b.sleeping)));
        for (const c of contacts) solvePosition(c);
    }
    // Rolling resistance: dissipate angular motion only while supported.
    // This models small material losses without replacing Coulomb friction.
    const supported = new Set();
    for (const c of contacts) {
        // Contact normal points A -> B. Positive y means A is above its support.
        if (c.a && c.normal.y < -.35) supported.add(c.a);
        if (c.b && c.normal.y > .35) supported.add(c.b);
    }
    for (const b of supported) if (!b.isStatic && !b.isKinematic && !b.sleeping) {
        const resistance = Math.min(5, b.friction * 2.5);
        b.omega *= Math.exp(-resistance * dt);
        b.vx *= Math.exp(-Math.min(.35, b.friction * .08) * dt);
    }
    perf.solver = smoothPerf(perf.solver, performance.now() - solverStart);
    // Solve ropes after rigid-body contacts so their endpoint constraints can
    // transfer tension back into the attached bodies during this substep.
    simulateRopes(dt);
    // Quiet bodies sleep after a short settling interval.
    for (const b of bodies) {
        if (b.isStatic || b.isKinematic) continue;
        if (drag && drag.body === b) { wakeBody(b); continue; }
        if (b.fixedRotation) b.omega = 0;
        const quiet = Math.hypot(b.vx, b.vy) < 6 / PX && Math.abs(b.omega) < .12;
        if (quiet) { b.sleepTime += dt; if (b.sleepTime > .5) { b.sleeping = true; b.vx = 0; b.vy = 0; b.omega = 0; } }
        else wakeBody(b);
    }
}

function step(dt) {
    const stepStart = performance.now();
    // Adaptive temporal subdivision is a practical CCD safeguard for this
    // sandbox: limit travel per microstep relative to the smallest feature.
    let maxTravel = 0, minFeature = Infinity;
    for (const b of bodies) {
        if (b.isStatic) continue;
        maxTravel = Math.max(maxTravel, (Math.hypot(b.vx, b.vy) + Math.abs(b.omega) * (b.type === "circle" ? b.radius : Math.hypot(b.w, b.h) * .5)) * dt);
        minFeature = Math.min(minFeature, b.type === "circle" ? b.radius * 2 :
            b.type === "compound" ? Math.min(...b.parts.map(p => Math.min(p.w, p.h))) : Math.min(b.w, b.h));
    }
    const substeps = clamp(Math.ceil(maxTravel / Math.max(4 / PX, minFeature * .22)), 1, 64);
    perf.substeps = substeps;
    const h = dt / substeps;
    for (let i = 0; i < substeps; i++)simulateSubstep(h);
    for (const b of bodies) { b.forceX = 0; b.forceY = 0; b.torque = 0; }
    perf.step = smoothPerf(perf.step, performance.now() - stepStart);
}

function normalizeBodyOptions(options = {}) {
    const pos = options.position || { x: options.x ?? 4.17, y: options.y ?? 1.04 };
    return {
        x: Number(pos.x) || 0, y: Number(pos.y) || 0,
        mass: clamp(Number(options.mass) || 5, .1, 1000),
        color: options.color || COLORS[0], angle: Number(options.angle) || 0,
        restitution: clamp(Number(options.restitution ?? 0.15), 0, 1),
        friction: clamp(Number(options.friction ?? 0.9), 0, 3),
        bodyType: options.isStatic ? "static" : (options.bodyType ?? "dynamic"),
        fixedRotation: !!options.fixedRotation
    };
}
function makeStaticEntity(options = {}, type = "box") {
    const pos = options.position || { x: options.x ?? 0, y: options.y ?? 0 };
    const entity = {
        id: nextStaticId++, type, x: Number(pos.x) || 0, y: Number(pos.y) || 0, angle: Number(options.angle) || 0,
        friction: clamp(Number(options.friction ?? .9), 0, 3), restitution: clamp(Number(options.restitution ?? .15), 0, 1),
        collisionLayer: normalizeCollisionBits(options.collisionLayer ?? options.layer, COLLISION_LAYER_DEFAULT),
        collisionMask: normalizeCollisionBits(options.collisionMask ?? options.mask, COLLISION_MASK_ALL),
        invMass: 0, invInertia: 0, vx: 0, vy: 0, omega: 0, isStatic: true, sleeping: true, color: options.color || "#71879b"
    };
    // Static colliders expose the same anchor-space conversion helpers as rigid bodies.
    entity.getWorldPoint = function (local) { return localToWorld(this, local); };
    entity.getLocalPoint = function (point) { return worldToLocal(this, point); };
    if (type === "circle") { entity.radius = Math.max(.005, Number(options.radius) || .25); entity.w = entity.h = entity.radius * 2; }
    else if (type === "compound") {
        if (!Array.isArray(options.parts) || !options.parts.length) throw new TypeError("Static compound requires a non-empty parts array.");
        entity.parts = options.parts.map(part => ({ x: Number(part.x) || 0, y: Number(part.y) || 0, w: Math.max(.005, Number(part.w) || .01), h: Math.max(.005, Number(part.h) || .01), ...normalizePartCollisionFilter(part) }));
        let ex = 0, ey = 0; for (const part of entity.parts) { ex = Math.max(ex, Math.abs(part.x) + part.w / 2); ey = Math.max(ey, Math.abs(part.y) + part.h / 2); }
        entity.w = ex * 2; entity.h = ey * 2;
    } else {
        entity.type = "box"; entity.w = Math.max(.005, Number(options.size?.x ?? options.width) || 1); entity.h = Math.max(.005, Number(options.size?.y ?? options.height) || 1);
    }
    entity.setCollisionFilter = function (layer, mask) { setCollisionFilter(this, layer, mask); return this; };
    entity.setPartCollisionFilter = function (index, layer, mask) {
        if (this.type !== "compound") throw new TypeError("setPartCollisionFilter is only available on compound colliders.");
        const part = this.parts[index]; if (!part) throw new RangeError("Compound part index is out of range.");
        if (layer !== undefined) part.collisionLayer = normalizeCollisionBits(layer, this.collisionLayer);
        if (mask !== undefined) part.collisionMask = normalizeCollisionBits(mask, this.collisionMask);
        staticBVHDirty = true; contactCache.clear(); return this;
    };
    entity.setPosition = function (v) { this.x = Number(v?.x) || 0; this.y = Number(v?.y) || 0; staticBVHDirty = true; contactCache.clear(); return this; };
    entity.setRotation = function (v) { this.angle = Number(v) || 0; staticBVHDirty = true; contactCache.clear(); return this; };
    entity.setSize = function (size) { if (this.type !== "box") throw new TypeError("setSize is only available on box static colliders."); this.w = Math.max(.005, Number(size?.x) || this.w); this.h = Math.max(.005, Number(size?.y) || this.h); staticBVHDirty = true; contactCache.clear(); return this; };
    entity.setRadius = function (radius) { if (this.type !== "circle") throw new TypeError("setRadius is only available on circle static colliders."); this.radius = Math.max(.005, Number(radius) || this.radius); this.w = this.h = this.radius * 2; staticBVHDirty = true; contactCache.clear(); return this; };
    entity.setParts = function (parts) { if (this.type !== "compound") throw new TypeError("setParts is only available on compound static colliders."); if (!Array.isArray(parts) || !parts.length) throw new TypeError("Static compound requires a non-empty parts array."); this.parts = parts.map(part => ({ x: Number(part.x) || 0, y: Number(part.y) || 0, w: Math.max(.005, Number(part.w) || .01), h: Math.max(.005, Number(part.h) || .01), ...normalizePartCollisionFilter(part) })); let ex = 0, ey = 0; for (const part of this.parts) { ex = Math.max(ex, Math.abs(part.x) + part.w / 2); ey = Math.max(ey, Math.abs(part.y) + part.h / 2); } this.w = ex * 2; this.h = ey * 2; staticBVHDirty = true; contactCache.clear(); return this; };
    entity.destroy = function () { worldAPI.removeStaticCollider(this); return this; };
    Object.defineProperty(entity, "position", { get() { return { x: this.x, y: this.y }; }, set(v) { this.setPosition(v); } });
    Object.defineProperty(entity, "rotation", { get() { return this.angle; }, set(v) { this.setRotation(v); } });
    staticColliders.push(entity); staticBVHDirty = true; contactCache.clear(); return entity;
}

const worldAPI = {
    get bodies() { return bodies.slice(); }, get ropes() { return ropes.slice(); }, get staticColliders() { return staticColliders.slice(); }, get staticColliderCount() { return staticColliders.length; },
    get gravity() { return { ...gravity }; }, set gravity(v) { gravity = { x: Number(v?.x) || 0, y: Number(v?.y) || 0 }; },
    get bodyCount() { return bodies.length; },
    get hasTileTerrain() { return !!tileTerrain; },
    get groundEnabled() { return groundEnabled; },
    setGroundEnabled(enabled) { groundEnabled = !!enabled; contactCache.clear(); for (const b of bodies) if (!b.isStatic) wakeBody(b); return this; },
    setGroundHeight(y) { const value = Number(y); if (!Number.isFinite(value)) throw new TypeError("Ground height must be finite."); groundY = value; contactCache.clear(); for (const b of bodies) if (!b.isStatic) wakeBody(b); return this; },
    setTileTerrain(options) { setTileTerrainProvider(options); return this; },
    removeTileTerrain() { setTileTerrainProvider(null); return this; },
    notifyTerrainChanged(bounds) { notifyTileTerrainChanged(bounds); return this; },
    createBox(options = {}) {
        const o = normalizeBodyOptions(options), size = options.size || { x: options.width ?? .94, y: options.height ?? .68 };
        const b = makeBox(o.x, o.y, Math.max(.005, Number(size.x) || .94), Math.max(.005, Number(size.y) || .68), o.mass, o.color, o.angle, o.restitution, o.friction);
        setBodyType(b, o.bodyType);
        if (o.fixedRotation) setBodyFixedRotation(b, true);
        setCollisionFilter(b, options.collisionLayer ?? options.layer, options.collisionMask ?? options.mask);
        bodies.push(b); return b;
    },
    createCircle(options = {}) {
        const o = normalizeBodyOptions(options), r = Math.max(.005, Number(options.radius) || .3125);
        const b = makeCircle(o.x, o.y, r, o.mass, o.color, o.restitution, o.friction);
        setBodyType(b, o.bodyType); if (o.fixedRotation) setBodyFixedRotation(b, true);
        setCollisionFilter(b, options.collisionLayer ?? options.layer, options.collisionMask ?? options.mask);
        bodies.push(b); return b;
    },
    createCompound(options = {}) {
        const o = normalizeBodyOptions(options);
        if (!Array.isArray(options.parts) || !options.parts.length) throw new TypeError("Compound body requires a non-empty parts array.");
        const b = makeCompound(o.x, o.y, options.parts, o.mass, o.color, o.restitution, o.friction); b.angle = o.angle;
        setBodyType(b, o.bodyType);
        if (o.fixedRotation) setBodyFixedRotation(b, true);
        setCollisionFilter(b, options.collisionLayer ?? options.layer, options.collisionMask ?? options.mask);
        bodies.push(b); return b;
    },
    createCompoundBody(options = {}) { return this.createCompound(options); },
    createStaticCollider(options = {}) { return makeStaticEntity(options, options.shape === "circle" ? "circle" : "box"); },
    createStaticBox(options = {}) { return makeStaticEntity(options, "box"); },
    createStaticCircle(options = {}) { return makeStaticEntity(options, "circle"); },
    createStaticCompound(options = {}) { return makeStaticEntity(options, "compound"); },
    createStaticChunk(options = {}) {
        const parts = options.parts || options.colliders;
        if (!Array.isArray(parts) || !parts.length) throw new TypeError("Static chunk requires a non-empty parts/colliders array.");
        return makeStaticEntity({ ...options, parts }, "compound");
    },
    removeStaticCollider(collider) { if (!collider) return; staticColliders = staticColliders.filter(c => c !== collider); ropes = ropes.filter(r => r.a.body !== collider && r.b.body !== collider); if (selectedRope && !ropes.includes(selectedRope)) selectedRope = null; if (ropeCreation?.first?.body === collider) ropeCreation = null; staticBVHDirty = true; contactCache.clear(); },
    createRope(bodyA, worldPointA, bodyB, worldPointB, colorInner = '#fff2d0', colorOuter = '#d8b47a') {
        if ((!bodies.includes(bodyA) && !staticColliders.includes(bodyA)) || (!bodies.includes(bodyB) && !staticColliders.includes(bodyB))) throw new Error("Both rope endpoints must belong to this world.");
        if (bodyA === bodyB) throw new Error("Rope endpoints must use two different bodies.");
        const previousCount = ropes.length;
        const created = createRope(bodyA, worldPointA, bodyB, worldPointB, colorInner, colorOuter);
        if (!created || ropes.length === previousCount) throw new Error("Rope could not be created; check that the anchors are at least 0.083 world units apart.");
        return ropes[ropes.length - 1];
    },
    removeBody(body) { removeBody(body); },
    removeRope(rope) { if (!rope) return; ropes = ropes.filter(r => r !== rope); if (selectedRope === rope) selectedRope = null; if (ropeCreation?.first?.rope === rope) ropeCreation = null; },
    clear() { bodies = []; ropes = []; staticColliders = []; staticBVH = null; staticBVHDirty = true; dynamicSpatialHash.clear(); dynamicBodiesSnapshot = []; contactCache.clear(); selected = null; selectedRope = null; ropeCreation = null; contactCache.clear(); },
    findBody(id) { return bodies.find(b => b.id === id) || null; },
    step(dt = FIXED_DT) { const amount = clamp(Number(dt) || FIXED_DT, 1 / 1000, .05); step(amount); },
    setGravity(x, y) { gravity = { x: Number(x) || 0, y: Number(y) || 0 }; return this; },
    getAABB(body) {
        return getAABB(body);
    },
    // Returns matching body references, newest-created first. layerMask filters
    // by each hit shape/compound part's collisionLayer. With firstOnly, returns
    // the first matching body or null instead of an array.
    queryPoint(point, options = {}) {
        return queryPoint(point, options);
    },
};
const Physics2D = {
    version: "0.5.4",
    CollisionLayer: Object.freeze({
        TERRAIN: COLLISION_LAYER_TERRAIN,
        PLAYER: COLLISION_LAYER_PLAYER,
        OBJECTS: COLLISION_LAYER_OBJECTS
    }),
    CollisionMask: Object.freeze({ All: COLLISION_MASK_ALL, None: 0 }),
    // Set false when an external game loop will call world.step(dt) itself.
    autoStep: true,
    RigidBody: RigidBody2D,
    pixelsPerUnit: PIXELS_PER_UNIT,
    world: worldAPI,
    ForceMode: Object.freeze({ Force: "force", Impulse: "impulse", Acceleration: "acceleration", VelocityChange: "velocityChange" }),
    get bodies() { return worldAPI.bodies; },
    get gravity() { return worldAPI.gravity; }, set gravity(v) { worldAPI.gravity = v; }
};
window.Physics2D = Physics2D;