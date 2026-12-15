const constellation = document.getElementById('constellation');
const canvasContext = constellation.getContext('2d');
const particles = [];

const MINIMUM_CONNECTION_RATIO = 0.25;
const MINIMUM_PARTICLE_COUNT = 20;
const PARTICLE_SPEED = 2;
const PARTICLE_MIN_RATIO = 0.001;
const PARTICLE_MAX_RATIO = 0.0025;
const PARTICLE_COLLISION_ENABLED = true;
const TRAJECTORY_SAMPLE_INTERVAL = 100;
const TRAJECTORY_MAX_POINTS = 60;
const PARTICLE_GRAVITY_STRENGTH = 0.02;    // 0.002
const PARTICLE_GRAVITY_RANGE = 32;
const PARTICLE_BPM_THRESHOLD = 145;
const PARTICLE_VELOCITY_EASE_MS = 1500;
const ENABLE_TRAJECTORY = true;
const ENABLE_LINES_BETWEEN_PARTICLES = false;

class BeatTempoEstimator {
    // Initializes the rolling onset history used to estimate tempo.
    constructor() {
        this.reset();
    }

    // Clears stale timing after silence, playback gaps, or unreliable beats.
    reset() {
        this.bpm = null;
        this.baseline = 0;
        this.previousEnergy = 0;
        this.rising = false;
        this.lastTime = null;
        this.lastBeat = null;
        this.intervals = [];
    }

    // Estimates tempo from regularly spaced energy peaks; this is not authoritative track metadata.
    sample(energy, time) {
        if (this.lastTime !== null && (time < this.lastTime || time - this.lastTime > 0.25)) {
            this.reset();
        }
        if (time === this.lastTime) {
            return this.bpm;
        }
        const elapsed = this.lastTime === null ? 1 / 60 : time - this.lastTime;
        this.lastTime = time;
        this.baseline += (energy - this.baseline) * (1 - Math.exp(-elapsed / 0.5));

        if (this.lastBeat !== null && time - this.lastBeat > 2) {
            this.bpm = null;
            this.intervals = [];
            this.lastBeat = null;
        }

        const peak = this.rising && energy < this.previousEnergy
            && this.previousEnergy > Math.max(0.04, this.baseline * 1.35);
        if (peak && (this.lastBeat === null || time - this.lastBeat >= 60 / 220)) {
            if (this.lastBeat !== null) {
                const interval = time - this.lastBeat;
                if (interval <= 1) {
                    this.intervals.push(interval);
                    if (this.intervals.length > 8) this.intervals.shift();
                    if (this.intervals.length >= 4) {
                        const sorted = [...this.intervals].sort((a, b) => {
                            // Orders intervals numerically for a robust median.
                            return a - b;
                        });
                        const median = sorted[Math.floor(sorted.length / 2)];
                        const consistent = this.intervals.every((value) => {
                            // Rejects irregular peaks rather than reporting a misleading tempo.
                            return Math.abs(value - median) / median < 0.15;
                        });
                        this.bpm = consistent ? 60 / median : null;
                        
                    }
                } else {
                    this.intervals = [];
                    //this.bpm = null;
                }
            }
            console.log('Estimated BPM:', this.bpm);
            this.lastBeat = time;
        }
        this.rising = energy > this.previousEnergy;
        this.previousEnergy = energy;
        return this.bpm;
    }
}

// Keeps the existing movement below the threshold and scales faster tempos proportionally.
function getTempoSpeedMultiplier(bpm) {
    return bpm !== null && bpm > PARTICLE_BPM_THRESHOLD ? bpm / PARTICLE_BPM_THRESHOLD : 1;
}

const tempoEstimator = new BeatTempoEstimator();
let estimatedBpm = null;

let analyser;
let frequencyData;
let audioContext;
const audioSources = new WeakMap();
let animationFrame;
let particleViewportSize = 0;
let lastGravityFrameTime = null;
let lastTrajectorySampleTime = null;
let onParticleOverlap = null;

// Matches the canvas resolution to the viewport and accounts for high-density screens.
function resizeConstellation() {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    constellation.width = window.innerWidth * pixelRatio;
    constellation.height = window.innerHeight * pixelRatio;
    constellation.style.width = `${window.innerWidth}px`;
    constellation.style.height = `${window.innerHeight}px`;
    canvasContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    updateParticleScale();
    particles.forEach((particle) => {
        if (particle.trajectory) {
            particle.trajectory.length = 0;
        }
    });
    lastTrajectorySampleTime = null;
}

// Creates the moving dots and gives each one a random position, speed, and size.
function createParticles() {
    particles.length = 0;
    const particleCount = Math.min(MINIMUM_PARTICLE_COUNT, Math.max(28, Math.floor(window.innerWidth / 24)));
    const viewportSize = Math.min(window.innerWidth, window.innerHeight);
    particleViewportSize = viewportSize;

    for (let index = 0; index < particleCount; index += 1) {
        particles.push({
            x: Math.random() * window.innerWidth,
            y: Math.random() * window.innerHeight,
            velocityX: (Math.random() - 0.5) * 0.24 * PARTICLE_SPEED,
            velocityY: (Math.random() - 0.5) * 0.24 * PARTICLE_SPEED,
            trajectory: [],
            size: viewportSize * (
                PARTICLE_MIN_RATIO + Math.random() * (PARTICLE_MAX_RATIO - PARTICLE_MIN_RATIO)
            )
        });
    }
}

// Preserves each particle's relative size when the shorter viewport dimension changes.
function updateParticleScale() {
    const viewportSize = Math.min(window.innerWidth, window.innerHeight);
    if (viewportSize <= 0) {
        return;
    }
    for (let index = 0; index < particles.length; index += 1) {
        const particle = particles[index];
        if (particleViewportSize > 0) {
            particle.size *= viewportSize / particleViewportSize;
            particle.velocityY *= viewportSize / particleViewportSize;  // test
            particle.velocityX *= viewportSize / particleViewportSize;  // test
        }
    }
    particleViewportSize = viewportSize;
}

// Connects the audio element to the Web Audio analyser so frequency data can be read.
async function setupAnalyser(audio) {
    try {
        if (!analyser) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 128;
            analyser.connect(audioContext.destination);
            frequencyData = new Uint8Array(analyser.frequencyBinCount);
        }
        let source = audioSources.get(audio);
        if (!source) {
            source = audioContext.createMediaElementSource(audio);
            source.connect(analyser);
            audioSources.set(audio, source);
        }
        await audioContext.resume();
    } catch (error) {
        console.error('Unable to initialize the constellation audio analyser:', error);
    }
}

// Draws a black recess with a shadowed upper edge and a subtle lower inner rim.
function drawParticleHole(particle, radius) {
    const shading = canvasContext.createRadialGradient(
        particle.x - radius * 0.25,
        particle.y - radius * 0.35,
        radius * 0.2,
        particle.x,
        particle.y,
        radius
    );
    shading.addColorStop(0, '#000000');
    //shading.addColorStop(0.65, '#000000');
    //shading.addColorStop(0.85, '#030608');
    shading.addColorStop(0.75, '#000000');
    shading.addColorStop(0.9, '#37424b');
    shading.addColorStop(1, '#152129');

    canvasContext.fillStyle = '#000000';
    canvasContext.beginPath();
    canvasContext.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
    canvasContext.fill();

    canvasContext.save();
    canvasContext.clip();
    canvasContext.fillStyle = shading;
    canvasContext.fillRect(particle.x - radius, particle.y - radius, radius * 2, radius * 2);
    canvasContext.strokeStyle = 'rgba(0, 0, 0, 0.95)';
    canvasContext.lineWidth = Math.max(0.3, radius * 0.15);
    canvasContext.shadowColor = '#000000';
    canvasContext.shadowBlur = radius * 0.35;
    canvasContext.shadowOffsetY = radius * 0.2;
    canvasContext.stroke();
    canvasContext.restore();
}

// Covers intersecting regions after shading so neither hole's inner rim crosses the overlap.
function drawHoleOverlaps(holes) {
    canvasContext.fillStyle = '#000000';
    for (let index = 0; index < holes.length; index += 1) {
        const hole = holes[index];
        for (let otherIndex = index + 1; otherIndex < holes.length; otherIndex += 1) {
            const other = holes[otherIndex];
            const distance = Math.hypot(hole.x - other.x, hole.y - other.y);
            if (distance >= hole.radius + other.radius) {
                continue;
            }

            canvasContext.save();
            canvasContext.beginPath();
            canvasContext.arc(hole.x, hole.y, hole.radius, 0, Math.PI * 2);
            canvasContext.clip();
            canvasContext.beginPath();
            canvasContext.arc(other.x, other.y, other.radius, 0, Math.PI * 2);
            canvasContext.fill();
            canvasContext.restore();
        }
    }
}

// Computes the same audio-reactive radius for collision detection and rendering.
function getParticleRadius(particle, audioLevel, frequencyLevel) {
    return particle.size * 2 * (1 + audioLevel * 4 + frequencyLevel * 8);
}

// Samples particle positions every 100 ms and draws a bounded line trail.
function drawParticleTrajectories(particleList, time) {
    if (!ENABLE_TRAJECTORY) {
        return;
    }

    particleList.forEach((particle) => {
        if (!Array.isArray(particle.trajectory)) {
            particle.trajectory = [];
        }
    });

    if (lastTrajectorySampleTime === null || time < lastTrajectorySampleTime) {
        lastTrajectorySampleTime = time;
        particleList.forEach((particle) => {
            particle.trajectory = [{ x: particle.x, y: particle.y }];
        });
    } else if (time - lastTrajectorySampleTime >= TRAJECTORY_SAMPLE_INTERVAL) {
        lastTrajectorySampleTime = time;
        particleList.forEach((particle) => {
            particle.trajectory.push({ x: particle.x, y: particle.y });
            if (particle.trajectory.length > TRAJECTORY_MAX_POINTS) {
                particle.trajectory.shift();
            }
        });
    }

    particleList.forEach((particle) => {
        if (particle.trajectory.length === 0) {
            particle.trajectory.push({ x: particle.x, y: particle.y });
        }
        if (particle.trajectory.length < 2) {
            return;
        }
        canvasContext.beginPath();
        canvasContext.moveTo(particle.trajectory[0].x, particle.trajectory[0].y);
        for (let index = 1; index < particle.trajectory.length; index += 1) {
            canvasContext.lineTo(particle.trajectory[index].x, particle.trajectory[index].y);
        }
        canvasContext.strokeStyle = 'rgba(0, 0, 0, 0.65)';
        canvasContext.lineWidth = Math.max(0.5, particle.size * 0.2);
        canvasContext.stroke();
    });
}

// Applies short-range attraction weighted by each particle's base-size mass.
function applyParticleGravity(particleList, frameScale) {
    for (let index = 0; index < particleList.length; index += 1) {
        const particle = particleList[index];
        for (let otherIndex = index + 1; otherIndex < particleList.length; otherIndex += 1) {
            const other = particleList[otherIndex];
            const dx = other.x - particle.x;
            const dy = other.y - particle.y;
            const distance = Math.hypot(dx, dy);
            const largerSize = Math.max(particle.size, other.size);
            const range = largerSize * PARTICLE_GRAVITY_RANGE;
            const gap = Math.max(0, distance - particle.radius - other.radius);
            if (distance === 0 || range === 0 || gap >= range) {
                continue;
            }

            const acceleration = largerSize * PARTICLE_GRAVITY_STRENGTH * frameScale * (1 - gap / range);
            const directionX = dx / distance;
            const directionY = dy / distance;
            const particlePull = acceleration * (other.size / largerSize) ** 2;
            const otherPull = acceleration * (particle.size / largerSize) ** 2;
            particle.velocityX += directionX * particlePull;
            particle.velocityY += directionY * particlePull;
            other.velocityX -= directionX * otherPull;
            other.velocityY -= directionY * otherPull;
        }
    }
}

// Separates overlapping holes and reflects incoming velocities across the contact tangent.
function resolveParticleCollisions(particleList, onOverlap = null) {
    if (!PARTICLE_COLLISION_ENABLED) {
        return;
    }
    for (let index = 0; index < particleList.length; index += 1) {
        const particle = particleList[index];
        for (let otherIndex = index + 1; otherIndex < particleList.length; otherIndex += 1) {
            const other = particleList[otherIndex];
            const dx = other.x - particle.x;
            const dy = other.y - particle.y;
            const distance = Math.hypot(dx, dy);
            const collisionDistance = particle.radius + other.radius;
            if (distance >= collisionDistance) {
                continue;
            }

            onOverlap?.();
            const relativeX = particle.velocityX - other.velocityX;
            const relativeY = particle.velocityY - other.velocityY;
            const relativeSpeed = Math.hypot(relativeX, relativeY);
            // Coincident centers use their relative motion, or a fixed axis if both are still.
            const normalX = distance === 0 ? (relativeSpeed === 0 ? 1 : relativeX / relativeSpeed) : dx / distance;
            const normalY = distance === 0 ? (relativeSpeed === 0 ? 0 : relativeY / relativeSpeed) : dy / distance;
            const separation = (collisionDistance - distance) / 2;
            particle.x -= normalX * separation;
            particle.y -= normalY * separation;
            other.x += normalX * separation;
            other.y += normalY * separation;

            // Resolve penetration without bouncing an already separating pair again.
            if (relativeX * normalX + relativeY * normalY <= 0) {
                continue;
            }
            const normalVelocity = particle.velocityX * normalX + particle.velocityY * normalY;
            const otherNormalVelocity = other.velocityX * normalX + other.velocityY * normalY;
            const scale = 2 * other.radius / collisionDistance;
            const otherScale = 2 * particle.radius / collisionDistance;
            const particle_velocityX = (particle.velocityX - 2 * normalVelocity * normalX) * scale;
            const particle_velocityY = (particle.velocityY - 2 * normalVelocity * normalY) * scale;
            const other_velocityX = (other.velocityX - 2 * otherNormalVelocity * normalX) * otherScale;
            const other_velocityY = (other.velocityY - 2 * otherNormalVelocity * normalY) * otherScale;
            particle.velocityX = particle_velocityX < 0 ? Math.max(-3.0, particle_velocityX) : Math.min(3.0, particle_velocityX);
            particle.velocityY = particle_velocityY < 0 ? Math.max(-3.0, particle_velocityY) : Math.min(3.0, particle_velocityY);
            other.velocityX = other_velocityX < 0 ? Math.max(-3.0, other_velocityX) : Math.min(3.0, other_velocityX);
            other.velocityY = other_velocityY < 0 ? Math.max(-3.0, other_velocityY) : Math.min(3.0, other_velocityY);
            const other_vect_speed = Math.sqrt(other.velocityX * other.velocityX + other.velocityY * other.velocityY);
            const particle_vect_speed = Math.sqrt(particle.velocityX * particle.velocityX + particle.velocityY * particle.velocityY);
            console.log(" other vector speed:", other_vect_speed.toFixed(3), "particle vector speed:", particle_vect_speed.toFixed(3));
        }
    }
}

// Eases a slow or fast component toward magnitude 1 without changing its sign.
function easeParticleVelocity(particle, component, time) {
    const velocity = particle[component];
    const key = `${component}Ease`;
    let ease = particle[key];
    if (!ease || velocity !== ease.lastVelocity) {
        const magnitude = Math.abs(velocity);
        if (magnitude === 0 || (magnitude >= 0.2 && magnitude <= 2.5)) {
            if (ease) particle[key] = null;
            return;
        }
        ease = { startTime: time, startVelocity: velocity, lastVelocity: velocity };
        particle[key] = ease;
    }

    const progress = Math.min(1, (time - ease.startTime) / PARTICLE_VELOCITY_EASE_MS);
    // Normalize the inverse-square curve so it reaches the target exactly at the end.
    const remaining = (1 / (1 + progress) ** 2 - 0.25) / 0.75;
    const target = Math.sign(ease.startVelocity);
    const nextVelocity = target + (ease.startVelocity - target) * remaining;
    particle[component] = nextVelocity;
    ease.lastVelocity = nextVelocity;
    if (progress === 1) particle[key] = null;
}

// Updates the constellation animation using audio levels to change movement and size.
function drawConstellation(time = 0) {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const minimumConnectionDistance = Math.min(width, height) * MINIMUM_CONNECTION_RATIO;
    let audioLevel = 0;

    if (analyser) {
        analyser.getByteFrequencyData(frequencyData);
        audioLevel = frequencyData.reduce((total, value) => total + value, 0)
            / frequencyData.length / 255;
        const bandCount = Math.min(4, frequencyData.length);
        let energy = 0;
        for (let index = 0; index < bandCount; index += 1) {
            energy += frequencyData[index] / 255;
        }
        estimatedBpm = tempoEstimator.sample(energy / bandCount, audioContext.currentTime);
    }

    const movementScale = (1 + audioLevel * 2) * getTempoSpeedMultiplier(estimatedBpm);
    canvasContext.clearRect(0, 0, width, height);
    // Moves each particle and wraps it around the viewport edges.
    particles.forEach((particle, index) => {
        const frequencyLevel = analyser
            ? frequencyData[index % frequencyData.length] / 255
            : 0;
        particle.radius = getParticleRadius(particle, audioLevel, frequencyLevel);
        easeParticleVelocity(particle, 'velocityX', time);
        easeParticleVelocity(particle, 'velocityY', time);
        particle.x += particle.velocityX * movementScale;
        particle.y += particle.velocityY * movementScale;

        let wrapped = false;
        if (particle.x < -30) {
            particle.x = width + 30;
            wrapped = true;
        }
        if (particle.x > width + 30) {
            particle.x = -30;
            wrapped = true;
        }
        if (particle.y < -30) {
            particle.y = height + 30;
            wrapped = true;
        }
        if (particle.y > height + 30) {
            particle.y = -30;
            wrapped = true;
        }
        if (wrapped) {
            particle.trajectory?.splice(0);
        }
    });

    const gravityFrameScale = lastGravityFrameTime === null
        ? 0
        : Math.min(Math.max((time - lastGravityFrameTime) / (1000 / 60), 0), 3);
    lastGravityFrameTime = time;
    applyParticleGravity(particles, gravityFrameScale);
    resolveParticleCollisions(particles, onParticleOverlap);
    drawParticleTrajectories(particles, time);

    if (ENABLE_LINES_BETWEEN_PARTICLES) {
        // Draws connections first so they cannot cross over the black particle holes.
        particles.forEach((particle, index) => {
            particles.slice(index + 1).forEach((otherParticle) => {
                const distanceX = particle.x - otherParticle.x;
                const distanceY = particle.y - otherParticle.y;
                const distance = Math.sqrt(distanceX ** 2 + distanceY ** 2);
                const connectionDistance = minimumConnectionDistance * (1 + audioLevel * 0.14);

                if (distance < connectionDistance) {
                    canvasContext.strokeStyle = '#000000';
                    canvasContext.lineWidth = 1;
                    canvasContext.beginPath();
                    canvasContext.moveTo(particle.x, particle.y);
                    canvasContext.lineTo(otherParticle.x, otherParticle.y);
                    canvasContext.stroke();
                }
            });
        });
    }

    for (const hole of particles) {
        drawParticleHole(hole, hole.radius);
    }
    drawHoleOverlaps(particles);

    animationFrame = requestAnimationFrame(drawConstellation);
}

resizeConstellation();
createParticles();
drawConstellation();
window.addEventListener('resize', () => {
    // Rebuilds the canvas and particle positions after the viewport changes size.
    resizeConstellation();
    //createParticles();
});
