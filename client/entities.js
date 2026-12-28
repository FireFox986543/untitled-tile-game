class Entity {
    constructor(position, size) {
        this.position = position;
        this.size = size;
    }

    // Note: sizes are in screen pixels, whereas the translate methods expect tile coords
    get screenX() { return translateX(this.position.x) - this.screenSize.width / 2; }
    get screenY() { return translateY(this.position.y) - this.screenSize.height / 2; }

    get screenSize() { return new Size(fromTileCoords(this.size.width), fromTileCoords(this.size.height)); }

    update(dt) { }
    render(dt, images) { }

    destroy() {
        arrayRemove(scene.entities, this);
    }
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

        this.clip = PlayerEntity.getPlayerClip(multiGame ? multiGame.playerSkin : Math.round(Math.random() * 4));

        // The physics body is the authoritative physical representation of the player.
        const physicsWorld = scene.physicsWorld;
        this.physicsBody = physicsWorld.createBox({
            position: { x: position.x, y: position.y },
            width: this.size.width,
            height: this.size.height,
            mass: 5,
            bodyType: "dynamic",
            fixedRotation: true,
            friction: 0.0,
            restitution: 0,
            collisionLayer: Physics2D.CollisionLayer.PLAYER,
        });
        this.physicsBody.collideWithRopes = false;
        this.physicsBody.noRender = true;
        this.physicsBody.layerm

        // These points are only used to detect climbable tiles, never for collision or movement resolution.
        this.ladderProbePoints = [
            new Vector2(-this.size.width / 2, this.size.height / 2),
            new Vector2(this.size.width / 2, this.size.height / 2),
            new Vector2(-this.size.width / 2, 0),
            new Vector2(this.size.width / 2, 0),
            new Vector2(-this.size.width / 2, -this.size.height / 2),
            new Vector2(this.size.width / 2, -this.size.height / 2)
        ];
    }

    syncFromPhysics() {
        const bodyPosition = this.physicsBody.position;
        this.position.x = bodyPosition.x;
        this.position.y = bodyPosition.y;

        this.velocity = new Vector2(this.physicsBody.vx, this.physicsBody.vy);
    }

    updateGroundState() {
        this.onGround = this.physicsBody.isGrounded;
    }

    syncInput(h) {
        this.lastHorizontal = this.horizontal;
        this.horizontal = h;
    }
    update(dt) {
        this.syncFromPhysics();
        this.inLadder = false;

        // Ladder detection remains tile-based game logic. It does not resolve
        // collisions or move the player.
        for (const point of this.ladderProbePoints) {
            const tileProperties = this.getPropertiesAt(this.position.add(point));
            if (tileProperties.climbable) {
                this.inLadder = true;
                break;
            }
        }

        this.updateGroundState();

        const body = this.physicsBody;
        const mass = body.mass;
        const gravity = scene.physicsWorld.gravity;
        const gravityControlled = this.inLadder || this.flyHack;

        // Horizontal movement is a velocity-targeting force controller.
        // A newly changed direction gets one braking frame, matching the
        // original controller's direction-change behavior without teleporting
        // or directly setting the rigidbody velocity.
        const inputChanged = this.lastHorizontal !== this.horizontal;
        const targetHorizontalVelocity = inputChanged ? 0 : this.horizontal * this.speed;
        const horizontalAcceleration = clamp(
            (targetHorizontalVelocity - body.vx) * 10,
            -Math.max(20, this.speed * 10),
            Math.max(20, this.speed * 10)
        );
        body.applyForce({ x: mass * horizontalAcceleration, y: 0 });
        this.lastHorizontal = this.horizontal;

        if (gravityControlled) {
            // Cancel gravity with force while climbing/flying, then use a
            // force controller for vertical movement.
            body.applyForce({ x: 0, y: -gravity.y * mass });

            const verticalInput =
                (getKey(KeyCode.KeyW) ? 1 : 0) +
                (getKey(KeyCode.KeyS) ? -1 : 0);
            const targetVerticalVelocity = verticalInput * 4;
            const verticalAcceleration = clamp(
                (targetVerticalVelocity - body.vy) * 10,
                -60,
                60
            );

            body.applyForce({ x: 0, y: mass * verticalAcceleration });
            this.onGround = false;
        }
        else {
            if (this.onGround && !scene.chatOpened &&
                (getKey(KeyCode.KeySpace) || getKey(KeyCode.KeyW))) {
                // Impulse gives the body the old jump takeoff speed while
                // allowing the physics engine to handle the resulting motion.
                body.applyImpulse({
                    x: 0,
                    y: mass * (14 - body.vy)
                });
                this.onGround = false;
                this.animation = 'jumping';
            }
            else if (this.onGround && this.animation === 'jumping') {
                this.animation = 'idle';
            }
            this.jumpTime = this.animation === 'jumping' ? this.jumpTime + dt : 0;
        }

        // Animation state is based on the rigidbody's actual velocity.
        this.velocity = new Vector2(body.vx, body.vy);

        if (this.animation !== 'jumping') {
            if (Math.abs(body.vx) > 0.001)
                this.animation = 'walking';
            else
                this.animation = 'idle';
        }

        if (multiGame) {
            if (this.chunkId !== this.lastChunkId && this.lastChunkId !== undefined) {
                multiGame.requestEmptyChunks();
                multiGame.cleanUpChunks();
            }

            if (this.position !== this.lastPosition &&
                scene.gameTime - this.lastMovementPacket > multiSettings.movementPacketInterval) {
                multiGame.sendMovementPacket();
                this.lastMovementPacket = scene.gameTime;
                this.lastPosition = this.position;
            }

            if (multiGame.tileChanges.length > 0 &&
                scene.gameTime - this.lastTileChangePacket > multiSettings.tilePacketInterval) {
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
    render(dt, images) {
        this.syncFromPhysics();
        const width = this.screenSize.width * 2;
        const height = this.screenSize.height;

        let upperOffsetY = 0;
        let upperOffsetX = 0;
        let armRR, armLR, legRR, legLR;

        const drawLeg = (n, x, r) => {
            ctx.save();
            ctx.translate(this.screenX + width * n + width / 8 + upperOffsetX, this.screenY + height * .625 + upperOffsetY);
            ctx.rotate(r);
            ctx.drawImage(images['player'], 4 + x, 20, 4, 12, -width / 8, 0, width / 4, height * .375);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'red');
                line(Vector2.zero, new Vector2(0, 100), 'brown');
            }

            ctx.restore();
        }
        const drawTorso = () => {
            ctx.save();
            ctx.translate(this.screenX + width / 4 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.drawImage(images['player'], 4, 8, 8, 12, -width / 4, 0, width / 2, height * .375);

            if (scene.DEBUG)
                fillCircle(0, 0, 2, 'blue');

            ctx.restore();
        };
        const drawHead = (r) => {
            ctx.save();
            ctx.translate(this.screenX + width / 4 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.rotate(r);
            // NOTE: this one's height should be 8 pixels from the source image, but to avoid rendering issues, we want to set it at almost 8 - that's why it's set at 7.9
            ctx.drawImage(images['player'], 0, 0, 16, 7.9, -width / 2, -height * .25, width, height * .25);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'green');
                line(Vector2.zero, new Vector2(0, 100), 'cyan');
            }

            ctx.restore();
        };
        const drawHands = (n, x, r) => {
            ctx.save();
            ctx.translate(this.screenX + width * n - width * .125 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.rotate(r);
            ctx.drawImage(images['player'], 0 + x, 8, 4, 12, -width * .125, 0, width / 4, height * .375);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'red');
                line(Vector2.zero, new Vector2(0, 100), 'brown');
            }

            ctx.restore();
        }

        /*if (this.animation === 'walking') {
            upperOffsetX = Math.pow(Math.sin(animationNow() * 8 * 2), 4) * 4;
            upperOffsetY = Math.pow(Math.sin(animationNow() * 8), 4) * 4 - 2
            armLR = Math.pow(Math.sin(animationNow() * 18), 4) * .3 + .3;
            armRR = Math.pow(Math.sin(animationNow() * 18), 4) * -.3 - .3;
            legLR = Math.pow(Math.cos(animationNow() * 18), 4) * .3 + .12;
            legRR = Math.pow(Math.cos(animationNow() * 18), 4) * -.3 - .12;

            const multiplier = clamp01(Math.abs(this.velocity.x / 2));

            armLR *= multiplier;
            armRR *= multiplier;
            legLR *= multiplier;
            legRR *= multiplier;
        }
        else {
            upperOffsetX = 0;
            upperOffsetY = 0;
            armLR = 0;
            armRR = 0;
            legLR = 0;
            legRR = 0;
        }*/

        drawLeg(0, 0, legLR); // Draw left leg (4, 20)
        drawLeg(.25, 4, legRR); // Draw right leg (8, 20)
        drawTorso();
        drawHead();
        drawHands(0, 0, armLR); // Draw left hand
        drawHands(.75, 12, armRR); // Draw right hand

        if (!scene.DEBUG) return;
        let screenPosition = translatePoint(this.position);
        fillCircle(screenPosition.x, screenPosition.y, 3, 'pink');
    }

    getPropertiesAt(point) {
        const p = getTileProperties(scene.getTileAt(Math.floor(point.x), Math.floor(point.y)));
        return p;
    }

    destroy() { console.error("Sorry, you can't destroy the player!"); }

    static getPlayerClip(x) {
        x %= 4;
        return new ClipRegion(11 * x, 0, 10, 34);
    }

    safeTeleport(x, y) {
        this.physicsBody.setPosition({ x, y });
        this.physicsBody.setVelocity({ x: 0, y: 0 });
        this.onGround = false;
        this.syncFromPhysics();
        scene.scrollX = this.position.x;
        scene.scrollY = this.position.y;

        scene.world.generateMissingChunks();
        organizeAt(scene.scrollX, scene.scrollY);
    }
}

class MultiPlayerEntity extends Entity {

    constructor(pos, clientId, playerName, playerSkin) {
        super(pos, PlayerEntity.playerSize);
        this.clientId = clientId;
        this.playerName = playerName;
        this.players = playerSkin;
        this.targetPosition = pos;
        this.lastPosUpdate = 0;

        this.clip = PlayerEntity.getPlayerClip(playerSkin);
    }

    update(dt) {
        this.position.x = lerp(this.position.x, this.targetPosition.x, clamp01((animationNow() - this.lastPosUpdate) / 1));
        this.position.y = lerp(this.position.y, this.targetPosition.y, clamp01((animationNow() - this.lastPosUpdate) / 1));
    }

    render(dt, images) {
        const width = this.screenSize.width * 2;
        const height = this.screenSize.height;

        let upperOffsetY = 0;
        let upperOffsetX = 0;
        let armRR, armLR, legRR, legLR;

        const drawLeg = (n, x, r) => {
            ctx.save();
            ctx.translate(this.screenX + width * n + width / 8 + upperOffsetX, this.screenY + height * .625 + upperOffsetY);
            ctx.rotate(r);
            ctx.drawImage(images['player'], 4 + x, 20, 4, 12, -width / 8, 0, width / 4, height * .375);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'red');
                line(Vector2.zero, new Vector2(0, 100), 'brown');
            }

            ctx.restore();
        }
        const drawTorso = () => {
            ctx.save();
            ctx.translate(this.screenX + width / 4 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.drawImage(images['player'], 4, 8, 8, 12, -width / 4, 0, width / 2, height * .375);

            if (scene.DEBUG)
                fillCircle(0, 0, 2, 'blue');

            ctx.restore();
        };
        const drawHead = (r) => {
            ctx.save();
            ctx.translate(this.screenX + width / 4 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.rotate(r);
            // NOTE: this one's height should be 8 pixels from the source image, but to avoid rendering issues, we want to set it at almost 8 - that's why it's set at 7.9
            ctx.drawImage(images['player'], 0, 0, 16, 7.9, -width / 2, -height * .25, width, height * .25);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'green');
                line(Vector2.zero, new Vector2(0, 100), 'cyan');
            }

            ctx.restore();
        };
        const drawHands = (n, x, r) => {
            ctx.save();
            ctx.translate(this.screenX + width * n - width * .125 + upperOffsetX, this.screenY + height * .25 + upperOffsetY);
            ctx.rotate(r);
            ctx.drawImage(images['player'], 0 + x, 8, 4, 12, -width * .125, 0, width / 4, height * .375);

            if (scene.DEBUG) {
                fillCircle(0, 0, 2, 'red');
                line(Vector2.zero, new Vector2(0, 100), 'brown');
            }

            ctx.restore();
        }

        /*if (this.animation === 'walking') {
            upperOffsetX = Math.pow(Math.sin(animationNow() * 8 * 2), 4) * 4;
            upperOffsetY = Math.pow(Math.sin(animationNow() * 8), 4) * 4 - 2
            armLR = Math.pow(Math.sin(animationNow() * 18), 4) * .3 + .3;
            armRR = Math.pow(Math.sin(animationNow() * 18), 4) * -.3 - .3;
            legLR = Math.pow(Math.cos(animationNow() * 18), 4) * .3 + .12;
            legRR = Math.pow(Math.cos(animationNow() * 18), 4) * -.3 - .12;

            const multiplier = clamp01(Math.abs(this.velocity.x / 2));

            armLR *= multiplier;
            armRR *= multiplier;
            legLR *= multiplier;
            legRR *= multiplier;
        }
        else {
            upperOffsetX = 0;
            upperOffsetY = 0;
            armLR = 0;
            armRR = 0;
            legLR = 0;
            legRR = 0;
        }*/

        drawLeg(0, 0, legLR); // Draw left leg (4, 20)
        drawLeg(.25, 4, legRR); // Draw right leg (8, 20)
        drawTorso();
        drawHead();
        drawHands(0, 0, armLR); // Draw left hand
        drawHands(.75, 12, armRR); // Draw right hand

        ctx.font = '32px "Jersey 10"';
        ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this.playerName, this.screenX + this.screenSize.width / 2, this.screenY - 20);

        if (!scene.DEBUG) return;
        let screenPosition = translatePoint(this.position);
        fillCircle(screenPosition.x, screenPosition.y, 3, 'pink');
    }
}