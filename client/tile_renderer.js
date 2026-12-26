let renderChunks = [];
let renderChunksToRerender = [];
let poolOriginX = 0;
let poolOriginY = 0;
const renderChunksAmount = 10; // There'll be a 10x10 pooled renderchunks available
const renderChunksSize = 4; // One render chunk will occupy 4 tiles
const cachedTileSize = 16;
const cachedChunkSize = cachedTileSize * renderChunksSize;
const dirtyChunks = new Set();

const TILE_CLIPS = Array.from({ length: 256 }, (_, i) => ({
    x: (i % 16) * 16,
    y: Math.floor(i / 16) * 16
}));

function setupTileRenderer(startX, startY) {
    renderChunks = [];
    dirtyChunks.clear();

    for (let x = 0; x < renderChunksAmount; x++) {
        for (let y = 0; y < renderChunksAmount; y++) {
            const rc = {
                x: x,
                y: y,
                canvas: new OffscreenCanvas(cachedChunkSize, cachedChunkSize),
                tileBuffer: new Uint8Array(renderChunksSize * (renderChunksSize + 1)),
            };

            rc.ctx = rc.canvas.getContext('2d');
            rc.ctx.imageSmoothingEnabled = false;
            renderChunks.push(rc);
        }
    }

    organizeAt(startX, startY);
}
function renderChunk(rc) {
    const c = rc.ctx;
    const drawSize = cachedTileSize;
    const atlas = images.tileAtlas;
    const tileBuffer = rc.tileBuffer;
    const size = renderChunksSize;

    for (let x = 0; x < size; x++) {
        const globalX = rc.x * size + x;
        const globalY = rc.y * size + size;

        tileBuffer[x] = scene.getTileAt(globalX, globalY);
    }

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const globalX = rc.x * size + x;
            const globalY = rc.y * size + (size - 1 - y);

            tileBuffer[(y + 1) * size + x] =
                scene.getTileAt(globalX, globalY);
        }
    }

    c.clearRect(0, 0, cachedChunkSize, cachedChunkSize);

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const globalX = rc.x * size + x;
            const globalY = rc.y * size + (size - 1 - y);
            const i = (y + 1) * size + x;
            let tileID = tileBuffer[i];

            if (tileID === 0)
                continue;

            const upperNeighbour = tileBuffer[i - size];
            tileID = handleTileVariants(globalX, globalY, tileID, upperNeighbour);
            const clip = TILE_CLIPS[tileID - 1];

            //c.filter = `brightness(${Math.random() * 100}%)`;
            renderTileInto(c, atlas, clip, x, y, drawSize);
        }

        // c.filter = 'none';
    }
}
function renderTileInto(ctx, atlas, clip, x, y, drawSize) {
    ctx.drawImage(atlas, clip.x, clip.y, 16, 16, x * drawSize, y * drawSize, drawSize, drawSize);
}
function specialMod(a, b) {
    return ((a % b) + b) % b;
}
function getRenderChunk(rcX, rcY) {
    const ix = specialMod(rcX - poolOriginX, renderChunksAmount);
    const iy = specialMod(rcY - poolOriginY, renderChunksAmount);

    const rc = renderChunks[ix * renderChunksAmount + iy];

    // Verify that this pool slot actually contains the requested chunk.
    if (rc.x !== rcX || rc.y !== rcY)
        return undefined;

    return rc;
}
function organizeChunks() {
    const sx = Math.floor(scene.scrollX / renderChunksSize);
    const sy = Math.floor(scene.scrollY / renderChunksSize);

    const limit = renderChunksAmount - 4 - 1; // The player should always have atleast 4 render chunks in each direction

    for (const rc of renderChunks) {
        let changed = false;

        if (rc.x < sx - limit) {
            rc.x += Math.ceil((sx - limit - rc.x) / renderChunksAmount) * renderChunksAmount;
            changed = true;
        }
        else if (rc.x > sx + limit) {
            rc.x -= Math.ceil((rc.x - sx - limit) / renderChunksAmount) * renderChunksAmount;
            changed = true;
        }

        if (rc.y < sy - limit) {
            rc.y += Math.ceil((sy - limit - rc.y) / renderChunksAmount) * renderChunksAmount;
            changed = true;
        }
        else if (rc.y > sy + limit) {
            rc.y -= Math.ceil((rc.y - sy - limit) / renderChunksAmount) * renderChunksAmount;
            changed = true;
        }

        if (changed) {
            renderChunk(rc);
        }
    }
}
function organizeAt(startX, startY) {
    startX = Math.floor(startX / renderChunksSize) - Math.floor(renderChunksAmount / 2);
    startY = Math.floor(startY / renderChunksSize) - Math.floor(renderChunksAmount / 2);
    poolOriginX = startX;
    poolOriginY = startY;

    for (let i = 0; i < renderChunksAmount * renderChunksAmount; i++) {
        const x = Math.floor(i / renderChunksAmount);
        const y = i % renderChunksAmount;

        renderChunks[i].x = x + startX;
        renderChunks[i].y = y + startY;
        renderChunk(renderChunks[i]);
    };
}
function updateTileModification(x, y) {
    const rcX = Math.floor(x / renderChunksSize);
    const rcY = Math.floor(y / renderChunksSize);

    markChunkDirty(getRenderChunk(rcX, rcY));
    markChunkDirty(getRenderChunk(rcX, Math.floor((y - 1) / renderChunksSize)));
}

function renderParallax() {
    const parallaxScaleX = 0.006;
    const parallaxScaleY = 0.015; // 0.015625 -> Perfect alignment with tiles, oneTileSize / renderSize (e.g.: 96 / 6144)
    const renderSize = 6144;
    let startX = viewport.viewLeft - revTranslateX(viewport.viewLeft) * parallaxScaleX * renderSize % renderSize;
    let startY = viewport.viewTop + revTranslateY(viewport.viewTop) * parallaxScaleY * renderSize % renderSize - renderSize;
    let cellX = Math.floor(revTranslateX(viewport.viewLeft) * parallaxScaleX);
    let cellY = Math.floor(revTranslateY(viewport.viewTop) * parallaxScaleY);

    if (scene.scrollX <= toTileCoords(viewport.visibleWidth2))
        startX -= renderSize;
    if (scene.scrollY <= -toTileCoords(viewport.visibleHeight2))
        startY += renderSize;

    const visibleFirstX = renderSize - (viewport.viewLeft - startX);
    const amountX = Math.ceil((viewport.visibleWidth - visibleFirstX) / renderSize) + 1;
    const visibleFirstY = renderSize - (viewport.viewTop - startY);
    const amountY = Math.ceil((viewport.visibleHeight - visibleFirstY) / renderSize) + 1;

    //ctx.font = '24px "Jersey 10"';
    //ctx.fillStyle = 'black';
    ctx.globalAlpha = 1; // Note, we don't care about the scaled alpha, as the background must be opaque!!!

    for (let y = 0; y < amountY; y++) {
        for (let x = 0; x < amountX; x++) {
            const tileX = ((cellX + x) % 4 + 4) % 4;
            const tileY = ((cellY - y) % 4 + 4) % 4;

            const sourceX = tileX * 512;
            const sourceY = (3 - tileY) * 512;

            const drawX = Math.ceil(startX + renderSize * x);
            const drawY = Math.ceil(startY + renderSize * y);

            ctx.drawImage(images['parallax'], sourceX, sourceY, 512, 512, Math.floor(drawX), Math.floor(drawY), Math.floor(renderSize + 1), Math.floor(renderSize + 1)); // Overdraw just 1 px to fix stitching issues, it's gone now
            /*ctx.fillStyle = 'white';
            ctx.fillText(`${tileX}   ${tileY}`, drawX + 20, startY + renderSize * (y + .5));*/
        }
    }

    /*ctx.fillStyle = 'red';
    ctx.fillText(`START ${startX}   ${startY}`, 700, 500);
    ctx.fillText(`CELL  ${cellX}   ${cellY}`, 700, 550);
    ctx.fillText(`DRAWN ${amountX}   ${amountY}`, 700, 600);*/
}

function renderBackground() {
    renderParallax();

    // Render backgrounds, SOOOOO many hours spent on this!!!
    const renderSize = oneTileScreenSize * renderChunksSize;
    let startX = viewport.viewLeft - revTranslateX(viewport.viewLeft) / renderChunksSize * renderSize % renderSize;
    let startY = viewport.viewTop + revTranslateY(viewport.viewTop) / renderChunksSize * renderSize % renderSize - renderSize;
    let cellX = Math.floor(revTranslateX(viewport.viewLeft) / renderChunksSize);
    let cellY = Math.floor(revTranslateY(viewport.viewTop) / renderChunksSize);

    if (scene.scrollX <= toTileCoords(viewport.visibleWidth2))
        startX -= renderSize;
    if (scene.scrollY <= -toTileCoords(viewport.visibleHeight2))
        startY += renderSize;

    const visibleFirstX = renderSize - (viewport.viewLeft - startX);
    const amountX = Math.ceil((viewport.visibleWidth - visibleFirstX) / renderSize) + 1;
    const visibleFirstY = renderSize - (viewport.viewTop - startY);
    const amountY = Math.ceil((viewport.visibleHeight - visibleFirstY) / renderSize) + 1;

    //ctx.font = '24px "Jersey 10"';
    //ctx.fillStyle = 'black';
    ctx.globalAlpha = 1; // Note, we don't care about the scaled alpha, as the background must be opaque!!!

    let skipped = 0;

    for (let y = 0; y < amountY; y++) {
        for (let x = 0; x < amountX; x++) {
            const tileX = cellX + x;
            const tileY = cellY - y;

            const rc = getRenderChunk(tileX, tileY);

            // No render chunk exist for this specific area
            if (rc === undefined) {
                skipped++;
                continue;
            }

            const drawX = Math.ceil(startX + renderSize * x);
            const drawY = Math.ceil(startY + renderSize * y);

            /*ctx.fillStyle = `rgb(${pseudo01(tileX, tileY, 23434.34) * 256}, ${pseudo01(tileX, tileY, 532.38) * 256}, ${pseudo01(tileX, tileY, -532.851) * 256})`
            ctx.fillRect(drawX, drawY, renderSize, renderSize);*/
            ctx.drawImage(rc.canvas, Math.floor(drawX), Math.floor(drawY), Math.floor(renderSize + 1), Math.floor(renderSize + 1)); // Overdraw just 1 px to fix stitching issues, it's gone now

            /*ctx.fillStyle = 'white';
            ctx.fillText(`${tileX}   ${tileY}`, drawX + 20, startY + renderSize * (y + .5));*/
        }
    }

    /*ctx.fillStyle = 'red';
    ctx.fillText(`START ${startX}   ${startY}`, 700, 500);
    ctx.fillText(`CELL  ${cellX}   ${cellY}`, 700, 550);
    ctx.fillText(`DRAWN ${amountX}   ${amountY}`, 700, 600);
    ctx.fillText(`SKIPPED ${skipped}`, 700, 650);*/
}
function handleTileVariants(x, y, t, u) {

    // Handle cacti
    if (t === TILES.CACTUS && u === TILES.AIR)
        return 256; // Note: 256 cannot be a tile id, but this represents the very last texture in the atlas
    // Handle short grass
    else if (t === TILES.SHORT_GRASS && u === TILES.SHORT_GRASS)
        return 254; // Large grass texture
    else if (t === TILES.DRY_GRASS && fastPseudo(x, y, 64.465, 100) % 3 === 0)
        return 253 // Dry grass second variation texture

    return t;
}

function markChunkDirty(rc) {
    if (rc)
        dirtyChunks.add(rc);
}
function updateDirtyChunks() {
    for (const rc of dirtyChunks)
        renderChunk(rc);

    dirtyChunks.clear();
}