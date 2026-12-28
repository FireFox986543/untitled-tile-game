class World {
    static gravity = -9.81;
    static seedDiff = 9007199254740991; // Number.MAX_SAFE_INTEGER

    constructor(seed = 0) {
        this.chunks = new Map();
        this.seed = seed;
        this.freeObjectsCanvases = [];
        this.freeObjectsBakingQueue = [];
    }

    addChunk(chunk) {
        this.chunks.set(chunk.chunkIdx, chunk);
    }
    getChunk(idx) { return this.chunks.get(idx); }
    chunkIdxExists(idx) { return this.chunks.has(idx); }

    #getChunkSpace(x, y) {
        x = Math.floor(x);
        y = Math.floor(y);

        // This is outside of the bounds on the y axis
        if (y < 0 || y >= Chunk.chunkSizeY)
            return [null, x, y];

        // Convert the x coordinate into a chunkIdx
        const chunkIdx = World.getChunkId(x);
        const chunk = this.getChunk(chunkIdx);

        // This x coordinate cannot be mapped onto an existing chunk
        if (chunk == null)
            return [null, x, y];

        // If the x coordinate is in the negative range, we want to convert it to the left (0) --> right (max) format, likewise in the positives, as the chunks expect that fromat
        if (x < 0)
            // Remember - this formula is similar to the one we've used in the background rendering algorithm
            x = (Chunk.chunkSizeX + (x % Chunk.chunkSizeX)) % Chunk.chunkSizeX;
        else
            // Or otherwise make sure that the x falls into the 0 through Chunk size X (default 16, like in the block-game)
            x %= Chunk.chunkSizeX;

        return [chunk, x, y];
    }

    getGlobalTileAt(x, y) {
        x = Math.floor(x);
        y = Math.floor(y);

        // The coordinates couldn't be mapped onto existing chunks or is at outside of the bounds
        if (y < 0 || y >= Chunk.chunkSizeY)
            return 255;

        const chunk = this.getChunk(World.getChunkId(x));

        if (chunk == null)
            return 255;

        const localX = (x % Chunk.chunkSizeX + Chunk.chunkSizeX) % Chunk.chunkSizeX;

        // Get the tile from that chunk
        return chunk.chunkTiles[scene.getIdxAtTile(localX, y)];
    }
    setGlobalTileAt(x, y, tile) {
        const [chunk, cx, cy] = this.#getChunkSpace(x, y);

        // The coordinates couldn't be mapped onto existing chunks or is at outside of the bounds
        if (chunk == null)
            return false;

        // Set the tile from that chunk
        const idx = scene.getIdxAtTile(cx, cy);
        if (chunk.chunkTiles[idx] === tile)
            return true;

        chunk.chunkTiles[idx] = tile;
        updateTileModification(x, y);
        return true;
    }

    static getXYFromChunkXY(chunkXY, chunkID) {
        return new Vector2(
            chunkID * Chunk.chunkSizeX + chunkXY.x,
            chunkXY.y
        );
    }
    static getChunkId(x) { return Math.floor(x / Chunk.chunkSizeX); }

    generateMissingChunks() {
        // Where is the player in chunk ids?
        const chunkBase = scene.player.chunkId;

        for (let i = -3; i < 3; i++) {
            // "i" is relative to the player
            const globalId = chunkBase + i;

            // This chunk hasn't been requested yet
            if (!this.getChunk(globalId))
                this.addChunk(SimpleChunkGenerator.generateTestChunk(globalId));
        }
    }

    update() {
        let obj;
        while ((obj = this.freeObjectsBakingQueue.shift()) !== undefined) {
            const canvas = new OffscreenCanvas(obj.extentsX * 16, obj.extentsY * 16);
            const ctx = canvas.getContext('2d');
            const atlas = images.tileAtlas;
            ctx.imageSmoothingEnabled = false;
            this.freeObjectsCanvases[obj.id] = {
                canvas: canvas,
                ctx: ctx,
                extentsX: obj.extentsX,
                extentsY: obj.extentsY,
            };

            for (let y = 0; y < obj.extentsY; y++) {
                for (let x = 0; x < obj.extentsX; x++) {
                    const mapY = obj.extentsY - 1 - y;
                    const i = mapY * obj.extentsX + x;

                    let tileID = obj.map[i];

                    if (tileID === 0)
                        continue;

                    const upperNeighbour = obj.map[i + obj.extentsX] || 0;

                    tileID = handleTileVariants(
                        obj.originX + x,
                        obj.originY + mapY,
                        tileID,
                        upperNeighbour
                    );

                    const clip = TILE_CLIPS[tileID - 1];

                    renderTileInto(ctx, atlas, clip, x, y, 16);
                }
            }
        }
    }

    handleDisconnection(x, y) {
        const n0 = !!getTileProperties(this.getGlobalTileAt(x, y + 1)).detach;
        const n1 = !!getTileProperties(this.getGlobalTileAt(x + 1, y)).detach;
        const n2 = !!getTileProperties(this.getGlobalTileAt(x, y - 1)).detach;
        const n3 = !!getTileProperties(this.getGlobalTileAt(x - 1, y)).detach;

        // Atleast it has 2 connections, we can check if it did remove something
        if (n0 + n1 + n2 + n3 >= 2) {
            const size = 31;
            const half = Math.floor(size / 2);
            const totalSize = size * size;

            const tileCache = new Uint8Array(totalSize);
            const detachableCache = new Uint8Array(totalSize);
            const visited = new Uint8Array(totalSize);
            const bodies = [];

            const greedy = (i, offsetX, offsetY, bodies) => {
                let width = 1;
                let height = 1;
                const x = i % size;
                const y = Math.floor(i / size);

                // Consume the origin node
                detachableCache[i] = 0;
                this.setGlobalTileAt(offsetX + x, offsetY + y, 0);

                // Expand right
                for (let eX = x + 1; eX < size; eX++) {
                    const thisI = y * size + eX;

                    if (detachableCache[thisI] === 1 && visited[thisI] === 1) {
                        width++;
                        // Consume this one, as this is also guaranteed
                        detachableCache[thisI] = 0;
                        this.setGlobalTileAt(offsetX + eX, offsetY + y, 0);
                    }
                    else
                        break;
                }

                // Expand up
                for (let eY = y + 1; eY < size; eY++) {
                    let stop = false;

                    // Expand right
                    for (let eX = 0; eX < width; eX++) {
                        const thisI = eY * size + x + eX;

                        if (!(detachableCache[thisI] === 1 && visited[thisI] === 1)) {
                            stop = true;
                            break;
                        }
                    }

                    if (stop)
                        break;

                    // If we moved right here, then we can consume this column too
                    for (let r = 0; r < width; r++) {
                        detachableCache[eY * size + x + r] = 0;
                        this.setGlobalTileAt(offsetX + x + r, offsetY + eY, 0);
                    }

                    height++;
                }

                bodies.bodies.push({ x: offsetX + x, y: offsetY + y, w: width, h: height });
                return width;
            }

            for (let ix = 0; ix < size; ix++) {
                for (let iy = 0; iy < size; iy++) {
                    const i = iy * size + ix;
                    const tile = this.getGlobalTileAt(ix - half + x, iy - half + y);
                    detachableCache[i] = getTileProperties(tile).detach ? 1 : 0;
                    tileCache[i] = tile;
                }
            }

            const center = half * size + half;
            detachableCache[center] = 0;
            tileCache[center] = 0;
            let reachedBoundary = false;

            const floodFill = (i, x, y) => {
                if (reachedBoundary || detachableCache[i] === 0 || visited[i] === 1)
                    return;

                if (x <= 0 || x >= size - 1 || y <= 0 || y >= size - 1) {
                    reachedBoundary = true;
                    console.log('Reached boundary at: ' + x + ', ' + y);
                    return;
                }

                visited[i] = 1;

                // X and Y coords are just to keep track of boundaries
                floodFill(i + 1, x + 1, y); // Right
                floodFill(i - 1, x - 1, y); // Left
                floodFill(i + size, x, y + 1); // Up
                floodFill(i - size, x, y - 1); // Down
            };

            // Upper, right, bottom and left neighbours to check
            const checks = [center + size, center + 1, center - size, center - 1];
            let first = true;

            checks.forEach(c => {
                if (!first)
                    visited.fill(0);

                if (detachableCache[c] === 1) {
                    const floodFillX = c % size;
                    const floodFillY = Math.floor(c / size);

                    floodFill(c, floodFillX, floodFillY);

                    if (!reachedBoundary) {
                        const startX = -half + x;
                        const startY = -half + y;
                        const thisBody = {
                            bodies: [],
                            originX: Infinity,
                            originY: Infinity,
                            extentsX: -Infinity,
                            extentsY: -Infinity,
                        };

                        for (let i = 0; i < totalSize; i++) {
                            if (visited[i] === 1 && detachableCache[i] === 1) {
                                i += greedy(i, startX, startY, thisBody);
                            }
                        }

                        if (thisBody.bodies.length > 0) {
                            const startX = x - half;
                            const startY = y - half;
                            let minX = Infinity;
                            let minY = Infinity;
                            let maxX = -Infinity;
                            let maxY = -Infinity;

                            thisBody.bodies.forEach(body => {
                                const localX = body.x - startX;
                                const localY = body.y - startY;

                                minX = Math.min(minX, localX);
                                minY = Math.min(minY, localY);
                                maxX = Math.max(maxX, localX + body.w);
                                maxY = Math.max(maxY, localY + body.h);
                            });

                            thisBody.originX = minX;
                            thisBody.originY = minY;
                            thisBody.extentsX = maxX - minX;
                            thisBody.extentsY = maxY - minY;

                            thisBody.map = new Uint8Array(thisBody.extentsX * thisBody.extentsY);

                            for (let y = 0; y < thisBody.extentsY; y++) {
                                for (let x = 0; x < thisBody.extentsX; x++) {
                                    const mapI = (thisBody.originY + y) * size + thisBody.originX + x;

                                    if (visited[mapI] === 1) {
                                        thisBody.map[y * thisBody.extentsX + x] = tileCache[mapI];
                                        tileCache[mapI] = 0;
                                    }
                                }
                            }

                            bodies.push(thisBody);
                        }
                    }

                    reachedBoundary = false;
                    first = false;
                }
            });

            console.log(bodies);
            if (bodies.length === 0)
                return;

            bodies.forEach(b => {
                console.log(b);

                if (!b.map || !b.bodies)
                    return;

                let totalArea = 0;
                let cx = 0;
                let cy = 0;

                for (const o of b.bodies) {
                    const w = o.w;
                    const h = o.h;
                    const area = w * h;

                    totalArea += area;
                    cx += (o.x + w * 0.5) * area;
                    cy += (o.y + h * 0.5) * area;
                }

                cx /= totalArea;
                cy /= totalArea;

                const parts = b.bodies.map(o => ({
                    x: o.x + o.w * 0.5 - cx,
                    y: o.y + o.h * 0.5 - cy,
                    w: o.w,
                    h: o.h
                }));

                const obj = scene.physicsWorld.createCompound({
                    x: cx,
                    y: cy,
                    parts,
                    mass: totalArea,
                    bodyType: "dynamic"
                });

                obj.canvasId = this.freeObjectsCanvases.length + this.freeObjectsBakingQueue.length;
                const textureLeft = x - half + b.originX;
                const textureBottom = y - half + b.originY;
                const textureTop = textureBottom + b.extentsY;
                const textureOffsetX = textureLeft - cx;
                const textureOffsetY = cy - textureTop;
                obj.textureOffsetX = textureOffsetX;
                obj.textureOffsetY = textureOffsetY;

                this.freeObjectsBakingQueue.push({
                    id: obj.canvasId,
                    map: b.map,
                    originX: b.originX,
                    originY: b.originY,
                    extentsX: b.extentsX,
                    extentsY: b.extentsY,
                });
            });
        }
    }
}

class Chunk {
    static chunkSizeX = 16;
    static chunkSizeY = 256;
    static totalSize = this.chunkSizeX * this.chunkSizeY;

    chunkIdx;
    chunkTiles;

    constructor(chunkIdx, chunkTiles) {
        this.chunkIdx = chunkIdx;
        this.chunkTiles = chunkTiles;
    }
}

class SimpleChunkGenerator {
    static generateTestChunk(chunkIdx) {
        const tilemap = new Uint8Array(Chunk.totalSize);

        // Generate perlin terrain
        for (let x = 0; x < Chunk.chunkSizeX; x++) {
            const globalX = chunkIdx * Chunk.chunkSizeX + x;
            const groundLevel = Math.floor(fraction(Noise.perlin(globalX / 20 + 23.23454, 10.01, 30.01 + scene.world.seed)) * 40) + 110;
            const dirtAmount = Math.round(pseudo01(x - 354.52, groundLevel + 984.523, -68.654 - scene.world.seed) + 3);

            let flower = pseudo01(x + 45.45, groundLevel - 45.45, 3.435 + scene.world.seed) < 0.1 ? TILES.TULIP : null;
            let stoneMat = TILES.STONE;
            let dirtMat = TILES.DIRT;
            let grassMat = TILES.GRASS;

            // Desert biome
            if (Noise.perlin(globalX / 40 + 832.168444, 486.325, -893.554 + scene.world.seed) * 100 > 60) {
                stoneMat = TILES.SANDSTONE;
                dirtMat = TILES.SAND;
                grassMat = TILES.SAND;
                flower = pseudo01(x - 3425.23, groundLevel + 234.324, -5734.3 + scene.world.seed) < 0.3 ? TILES.DEAD_PLANT : null;

                if (!flower) {
                    if (pseudo01(x - 9134.3425, groundLevel - 782.32, -445.34 - scene.world.seed) < 0.1) {
                        flower = TILES.CACTUS;

                        for (let j = 1; j <= 3; j++)
                            if (pseudo01(x + 324.4, groundLevel + 234.342, 43.33 - scene.world.seed) < 0.6)
                                tilemap[(groundLevel + j) * Chunk.chunkSizeX + x] = flower;
                            else
                                break;
                    }
                    else if (pseudo01(x + 5641.654, groundLevel - 68465.58, 9852.6546 + scene.world.seed) < .6)
                        flower = TILES.DRY_GRASS;
                    else if (pseudo01(x + 5641.654, groundLevel - 68465.58, 9852.6546 - scene.world.seed) < .72)
                        flower = TILES.BOULDERS;
                }
            }
            else if (!flower && pseudo01(x + 684.65, groundLevel - 84.3, -1011.8 + scene.world.seed) < .7) {
                flower = TILES.SHORT_GRASS;

                if (pseudo01(x + 4856.86, groundLevel + 165.16, -35735.43 + scene.world.seed) < .3)
                    tilemap[(groundLevel + 2) * Chunk.chunkSizeX + x] = flower;

            }

            for (let y = 0; y < groundLevel; y++)
                tilemap[y * Chunk.chunkSizeX + x] = (y >= groundLevel - dirtAmount) ? dirtMat : stoneMat;

            tilemap[groundLevel * Chunk.chunkSizeX + x] = grassMat;

            if (flower)
                tilemap[(groundLevel + 1) * Chunk.chunkSizeX + x] = flower;

            tilemap[x] = TILES.BASEROCK;
        }

        // Carvers
        for (let y = 1; y < Chunk.chunkSizeY; y++) {
            const rowOffset = y * Chunk.chunkSizeX;

            for (let x = 0; x < Chunk.chunkSizeX; x++) {
                const idx = rowOffset + x;
                const globalX = chunkIdx * Chunk.chunkSizeX + x;
                const globalY = y;

                if (Noise.perlin(globalX / 20 + 46.564, globalY / 20 - 846.35, -464.84 + scene.world.seed) < .42 - clamp01(y / 1200))
                    tilemap[idx] = 0;
            }
        }

        return new Chunk(chunkIdx, tilemap);
    }
}

const TILES = Object.freeze({
    AIR: 0,
    STONE: 1,
    COBBLE_STONE: 2,
    DIRT: 3,
    GRASS: 4,
    SAND: 5,
    LOG1: 6,
    PLANK1: 7,
    LEAVES1: 8,
    LOG2: 9,
    PLANK2: 10,
    LEAVES2: 11,
    WATER: 12,
    LAVA: 13,
    OBSIDIAN: 14,
    TULIP: 15,
    CACTUS: 16,
    DEAD_PLANT: 17,
    ANCIENT_THINGY: 18,
    ANCIENT_THINGY2: 19,
    DARK_BRICKS: 20,
    DIAMOND_ORE: 21,
    SANDSTONE: 22,
    SHORT_GRASS: 23,
    LADDER: 24,
    BOULDERS: 25,
    DRY_GRASS: 26,
    TORCH: 27,
    BASEROCK: 28,

    BORDER_TILE: 255,
});
const TILEPROPERTIES = Object.freeze({
    [TILES.AIR]: { solid: false, breakable: false, detach: false, },
    [TILES.STONE]: { solid: true, breakable: true, detach: true, },
    [TILES.COBBLE_STONE]: { solid: true, breakable: true, detach: true, },
    [TILES.DIRT]: { solid: true, breakable: true, detach: true, },
    [TILES.GRASS]: { solid: true, breakable: true, detach: true, },
    [TILES.SAND]: { solid: true, breakable: true, detach: true, },
    [TILES.LOG1]: { solid: true, breakable: true, detach: true, },
    [TILES.PLANK1]: { solid: true, breakable: true, detach: true, },
    [TILES.LEAVES1]: { solid: false, breakable: true, detach: true, },
    [TILES.LOG2]: { solid: true, breakable: true, detach: true, },
    [TILES.PLANK2]: { solid: true, breakable: true, detach: true, },
    [TILES.LEAVES2]: { solid: false, breakable: true, detach: true, },
    [TILES.WATER]: { solid: false, breakable: false, detach: false, },
    [TILES.LAVA]: { solid: false, breakable: false, detach: false, },
    [TILES.OBSIDIAN]: { solid: true, breakable: true, detach: true, },
    [TILES.TULIP]: { solid: false, breakable: true, detach: false, },
    [TILES.CACTUS]: { solid: false, breakable: true, detach: false, },
    [TILES.DEAD_PLANT]: { solid: false, breakable: true, detach: false, },
    [TILES.ANCIENT_THINGY]: { solid: true, breakable: true, detach: true, },
    [TILES.ANCIENT_THINGY2]: { solid: true, breakable: true, detach: true, },
    [TILES.DARK_BRICKS]: { solid: true, breakable: true, detach: true, },
    [TILES.DIAMOND_ORE]: { solid: true, breakable: true, detach: true, },
    [TILES.SANDSTONE]: { solid: true, breakable: true, detach: true, },
    [TILES.SHORT_GRASS]: { solid: false, breakable: true, detach: false, },
    [TILES.LADDER]: { solid: false, breakable: true, detach: false, climbable: true },
    [TILES.BOULDERS]: { solid: false, breakable: true, detach: false, },
    [TILES.DRY_GRASS]: { solid: false, breakable: true, detach: false, },
    [TILES.TORCH]: { solid: false, breakable: true, detach: false, },
    [TILES.BASEROCK]: { solid: true, breakable: false, detach: false, },
});
const DEFAULT_TILEPROPERTIES = Object.freeze({
    solid: false,
    breakable: true,
    detach: false,
});

// HELPERS
function getTileProperties(tileID) { return TILEPROPERTIES[tileID] ?? DEFAULT_TILEPROPERTIES; }