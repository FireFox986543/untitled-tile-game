class Vector2 {
    static get zero() { return new Vector2(0, 0); };
    static get one() { return new Vector2(1, 1); };
    static get up() { return new Vector2(0, 1); };
    static get down() { return new Vector2(0, -1); };
    static get left() { return new Vector2(-1, 0); };
    static get right() { return new Vector2(1, 0); };

    constructor(x, y) {
        this.x = x;
        this.y = y;
    }

    add(p) { return new Vector2(this.x + p.x, this.y + p.y); }
    subtr(p) { return new Vector2(this.x - p.x, this.y - p.y); }
    negate() { return new Vector2(-this.x, -this.y); }
    multiply(b) { return new Vector2(this.x * b, this.y * b); }
    divide(b) { return new Vector2(this.x / b, this.y / b); }
    equals(p) { return this.x === p.x && this.y === p.y; }

    get sqrMagnitude() { return this.x * this.x + this.y * this.y; }
    get magnitude() { return Math.sqrt(this.sqrMagnitude); }

    static distance(a, b) { return Math.sqrt(this.sqrDistance(a, b)); }
    static sqrDistance(a, b) { return Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2); }

    static angleTowards(a, b) { return Math.atan2(b.y - a.y, b.x - a.x); }
    // NOTE: before it was called 'moveDirection', so replace that old knowledge with this more accurate name
    static fromAngle(angle, magnitude = 1) { return new Vector2(Math.cos(angle) * magnitude, Math.sin(angle) * magnitude); }
    static normalize(a) {
        const mag = a.magnitude;
        return mag === 0 ? Vector2.zero : a.divide(mag);
    }

    toString() { return `(${this.x.toFixed(2)}, ${this.y.toFixed(2)})`; }
}
class Size {
    static get zero() { return new Size(0, 0); };
    static get one() { return new Size(1, 1); };

    get area() { return this.width * this.height; }

    constructor(width, height) {
        this.width = width;
        this.height = height;
    }
}
class Rect {
    static get identity() { return new Rect(0, 0, 0, 0); };

    constructor(x, y, width, height) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
    }

    static fromPointSize(point, size) {
        return new Rect(point.x, point.y, size.width, size.height);
    }
}

const DIRECTION = Object.freeze({
    NORTH: 0,
    EAST: 1,
    SOUTH: 2,
    WEST: 3,
});

setInterval(() => {
    scene.processReceivedChunks();
}, 100);

class AgentScene {

    world;
    isMultiGame = true;
    chatOpened = false;
    chat = [];
    #receivedFirstChunks = false;

    #lastRCChunk = new Vector2(0, 0);

    constructor() {
        this.world = new World();
        this.gameTime = 0;
        this.entities = [];
    }

    getIdxAtTile(x, y) { return y * Chunk.chunkSizeX + x; }
    getXYCoordsFromIdx(idx) { return new Vector2(idx % Chunk.chunkSizeX, Math.floor(idx / Chunk.chunkSizeX)); }
    getTileAt(x, y) { return this.world.getGlobalTileAt(x, y); }
    setTileAt(x, y, tile) { return this.world.setGlobalTileAt(x, y, tile); }

    processReceivedChunks() {
        if (multiGame && multiGame.receivedChunks) {
            multiGame.receivedChunks.forEach(chunk => this.world.addChunk(chunk));
            multiGame.receivedChunks = null;
        }
    }

    addToChat(msg) {
        if (this.chat.length >= 16)
            this.chat.shift();

        this.chat.push(msg);
    }

    gameLoop(dt) { }
    render(dt) { }
    onLoad() { }
    onUnload() { }
}

class World {
    static gravity = -9.81;
    static seedDiff = 9007199254740991; // Number.MAX_SAFE_INTEGER
    
    constructor(seed = 0) {
        this.chunks = new Map();
        this.seed = seed;
    }

    addChunk(chunk) {
        this.chunks.set(chunk.chunkIdx, chunk);
    }
    getChunk(idx) { return this.chunks.get(idx); }
    chunkIdxExists(idx) { return this.chunks[idx] != null; }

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
        const [chunk, cx, cy] = this.#getChunkSpace(x, y);

        // The coordinates couldn't be mapped onto existing chunks or is at outside of the bounds
        if (chunk == null)
            return 255;

        // Get the tile from that chunk
        return chunk.chunkTiles[scene.getIdxAtTile(cx, cy)];
    }
    setGlobalTileAt(x, y, tile) {
        const [chunk, cx, cy] = this.#getChunkSpace(x, y);

        // The coordinates couldn't be mapped onto existing chunks or is at outside of the bounds
        if (chunk == null)
            return false;

        // Set the tile from that chunk
        const idx = scene.getIdxAtTile(cx, cy);
        if(chunk.chunkTiles[idx] === tile)
            return true;

        chunk.chunkTiles[idx] = tile;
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
        const toRequest = [];

        for (let i = -3; i < 3; i++) {
            // "i" is relative to the player
            const globalId = chunkBase + i;

            // This chunk hasn't been requested yet
            if (!this.getChunk(globalId))
                this.addChunk(SimpleChunkGenerator.generateTestChunk(globalId));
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
    [TILES.AIR]: { solid: false, breakable: false },
    [TILES.STONE]: { solid: true, breakable: true },
    [TILES.COBBLE_STONE]: { solid: true, breakable: true },
    [TILES.DIRT]: { solid: true, breakable: true },
    [TILES.GRASS]: { solid: true, breakable: true },
    [TILES.SAND]: { solid: true, breakable: true },
    [TILES.LOG1]: { solid: true, breakable: true },
    [TILES.PLANK1]: { solid: true, breakable: true },
    [TILES.LEAVES1]: { solid: false, breakable: true },
    [TILES.LOG2]: { solid: true, breakable: true },
    [TILES.PLANK2]: { solid: true, breakable: true },
    [TILES.LEAVES2]: { solid: false, breakable: true },
    [TILES.WATER]: { solid: false, breakable: false },
    [TILES.LAVA]: { solid: false, breakable: false },
    [TILES.OBSIDIAN]: { solid: true, breakable: true },
    [TILES.TULIP]: { solid: false, breakable: true },
    [TILES.CACTUS]: { solid: false, breakable: true },
    [TILES.DEAD_PLANT]: { solid: false, breakable: true },
    [TILES.ANCIENT_THINGY]: { solid: true, breakable: true },
    [TILES.ANCIENT_THINGY2]: { solid: true, breakable: true },
    [TILES.DARK_BRICKS]: { solid: true, breakable: true },
    [TILES.DIAMOND_ORE]: { solid: true, breakable: true },
    [TILES.SANDSTONE]: { solid: true, breakable: true },
    [TILES.SHORT_GRASS]: { solid: false, breakable: true },
    [TILES.LADDER]: { solid: false, breakable: true, climbable: true },
    [TILES.BOULDERS]: { solid: false, breakable: true, },
    [TILES.DRY_GRASS]: { solid: false, breakable: true, },
    [TILES.TORCH]: { solid: false, breakable: true, },
    [TILES.BASEROCK]: { solid: true, breakable: false, },
});

// HELPERS
function getTileProperties(tileID) { const p = TILEPROPERTIES[tileID]; return p != null ? p : { solid: true, breakable: false }; }


class Entity {
    constructor(position, size) {
        this.position = position;
        this.size = size;
    }

    update(dt) { }
}

class PlayerEntity extends Entity {
    static get playerSize() { return new Size(.45, 1.8); };
    
    get chunkId() { return World.getChunkId(this.position.x); }
    flyHack = false;
    
    constructor(position, speed) {
        super(position, PlayerEntity.playerSize);
        this.speed = speed;
        this.horizontal = 0;
        this.lastHorizontal = 0;
        this.velocity = new Vector2(0, 0);
        this.onGround = false;
        this.inLadder = false;
        this.jumpTime = 0;
        this.animation = '';

        this.lastChunkId = undefined;
        this.lastPosition = undefined;
        this.lastMovementPacket = scene.gameTime;
        this.lastTileChangePacket = scene.gameTime;

        this.collision = {
            points: [
                new Vector2(-this.size.width / 2, this.size.height / 2),
                new Vector2(this.size.width / 2, this.size.height / 2),
                new Vector2(-this.size.width / 2, 0),
                new Vector2(this.size.width / 2, 0),
                new Vector2(-this.size.width / 2, -this.size.height / 2),
                new Vector2(this.size.width / 2, -this.size.height / 2),
            ],
            stepSolverResolution: 20,
        };
        this.collision.northPoints = [this.collision.points[0], this.collision.points[1]];
        this.collision.eastPoints = [this.collision.points[1], this.collision.points[3], this.collision.points[5]];
        this.collision.southPoints = [this.collision.points[4], this.collision.points[5]];
        this.collision.westPoints = [this.collision.points[0], this.collision.points[2], this.collision.points[4]];

        this.clip = PlayerEntity.getPlayerClip(multiGame ? multiGame.playerSkin : Math.round(Math.random() * 4));
    }

    update(dt) {
        this.inLadder = false;

        // Check if the player is inside a ladder
        this.collision.points.forEach(p => {
            const dt = this.getPropertiesAt(this.position.add(p));
            this.inLadder ||= !!dt.climbable;
        });

        if (this.inLadder || this.flyHack) {
            // Handle movement in ladder
            const vertical = (getKey(KeyCode.KeyW) ? 1 : 0) + (getKey(KeyCode.KeyS) ? -1 : 0);

            if (vertical !== 0)
                this.velocity.y = clamp(this.velocity.y + vertical / 2, -2, 2);
            else
                this.velocity.y *= 0.95;
        }
        else {
            // Handle gravity
            if (this.onGround) {
                if (!scene.chatOpened && (getKey(KeyCode.KeySpace) || getKey(KeyCode.KeyW))) {
                    this.velocity.y = 6.8;
                    this.animation = 'jumping';
                }
                else {
                    // Push the player just a touch bit down to make sure the contact with the ground is maintained
                    this.velocity.y = -0.1;

                    if (this.animation === 'jumping')
                        this.animation = 'idle';
                }
            }
            else
                this.velocity.y += World.gravity * dt;

            this.jumpTime = this.animation === 'jumping' ? this.jumpTime + dt : 0;
        }

        // Move the player along the x axis based on the velocities
        // If we've stopped or changed directions
        if (this.lastHorizontal !== this.horizontal) {
            this.lastHorizontal = this.horizontal;
            this.velocity.x = 0;
        }
        else
            this.velocity.x = Math.max(Math.min(this.velocity.x + this.horizontal * dt * this.speed, this.speed), -this.speed)

        if (Math.abs(this.velocity.y) > 0.01) {
            // The tryToMove function returns if we've hit a collider
            // And by this way we could determine if we're grounded by checking if we moved down did we hit anything? 
            let hitCollider = this.tryToMove(this.velocity.y > 0 ? DIRECTION.NORTH : DIRECTION.SOUTH, Math.abs(this.velocity.y) * dt);
            this.onGround = this.velocity.y < 0 && hitCollider;

            // If we hit the ceiling, give the player a little "headbump" ;D
            if (hitCollider && this.velocity.y > 0)
                this.velocity.y = -1;
        }
        if (Math.abs(this.velocity.x) > 0.01) {
            let hitCollider = this.tryToMove(this.velocity.x > 0 ? DIRECTION.EAST : DIRECTION.WEST, Math.abs(this.velocity.x) * dt);

            // If we hit a wall, stop the player from going horizontally
            if (hitCollider)
                this.velocity.x = 0;
        }

        if (this.animation !== 'jumping') {
            if (Math.abs(this.velocity.x) > 0.001)
                this.animation = 'walking';
            else
                this.animation = 'idle';
        }

        if (multiGame) {
            if (this.chunkId !== this.lastChunkId && this.lastChunkId !== undefined) {
                multiGame.requestEmptyChunks();
                multiGame.cleanUpChunks();
            }

            if (this.position !== this.lastPosition && scene.gameTime - this.lastMovementPacket > multiSettings.movementPacketInterval) {
                multiGame.sendMovementPacket();
                this.lastMovementPacket = scene.gameTime;
                this.lastPosition = this.position;
            }

            if (multiGame.tileChanges.length > 0 && scene.gameTime - this.lastTileChangePacket > multiSettings.tilePacketInterval) {
                multiGame.sendTileChanges();
                this.lastTileChangePacket = scene.gameTime;
            }
        }
        else {
            if (this.chunkId !== this.lastChunkId && this.lastChunkId !== undefined)
                scene.world.generateMissingChunks();
        }

        this.lastChunkId = this.chunkId;
    }

    tryToMove(dir, amount) {
        let pointsNew = null;
        let vector = null;

        switch (dir) {
            case DIRECTION.NORTH:
                pointsNew = this.collision.northPoints;
                vector = new Vector2(0, 1);
                break;
            case DIRECTION.EAST:
                pointsNew = this.collision.eastPoints;
                vector = new Vector2(1, 0);
                break;
            case DIRECTION.SOUTH:
                pointsNew = this.collision.southPoints;
                vector = new Vector2(0, -1);
                break;
            case DIRECTION.WEST:
                pointsNew = this.collision.westPoints;
                vector = new Vector2(-1, 0);
                break;
        }

        if (pointsNew == null)
            throw new Error("Unable to determine direction from 'dir' parameter!", dir);

        let pos = this.position.add(vector.multiply(amount));
        let hitAnything = false;

        // We hit a collider
        if (this.collided(pointsNew, pos)) {
            hitAnything = true;
            const oneUnit = 1 / this.collision.stepSolverResolution;
            pos = this.position;

            for (let step = 0; step < this.collision.stepSolverResolution; step++) {
                let testPos = pos.add(vector.multiply(amount * oneUnit));

                // Here we've hit the wall/ceiling/floor
                if (this.collided(pointsNew, testPos))
                    break;

                pos = testPos;
            }
        }

        this.position = pos;
        return hitAnything;
    }
    getPropertiesAt(point) {
        const p = getTileProperties(scene.getTileAt(Math.floor(point.x), Math.floor(point.y)));
        return p;
    }
    collided(points, origin) {
        let collided = false;

        points.forEach(p => {
            const dt = this.getPropertiesAt(origin.add(p));
            if (dt.solid)
                collided = true;
        });

        if(this.flyHack)
            return false;

        return collided;
    }

    safeTeleport(x, y) {
        this.position = new Vector2(x, y);
        scene.scrollX = this.position.x;
        scene.scrollY = this.position.y;

        scene.world.generateMissingChunks();
        organizeAt(scene.scrollX, scene.scrollY);
    }
}

const scene = new AgentScene();

class MultiPlayerEntity extends Entity {

    constructor(pos, clientId, playerName, playerSkin) {
        super(pos, PlayerEntity.playerSize);
        this.clientId = clientId;
        this.playerName = playerName;
        this.players = playerSkin;
    }
}