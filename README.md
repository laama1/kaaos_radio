# README
Install and configure icecast.
Install and configure a web server.

Install node dependencies like sass using:

> npm install

Compile scss manually using:

> npx sass style.scss style.css --no-source-map

or in real time after every save, using "watch" parameter

> npx sass --watch style.scss:style.css

## Click sound

`scripts/click-sound.js` defines `ClickSound`, which synthesizes a short click
without an audio file. The site's play/pause buttons share one instance and play
the sound when clicked. Overlapping particle holes also play a click while
collision detection is enabled, after a play/pause click has unlocked audio.
Set `PARTICLE_OVERLAP_SOUND_ENABLED` in `scripts/main.js` to `false` to disable
particle overlap sounds without affecting play/pause clicks.
For other controls, create an instance and call `play()` from a user gesture:

```js
const clickSound = new ClickSound();
button.addEventListener('click', () => {
    // Report audio initialization or playback failures.
    clickSound.play().catch(error => console.error('Unable to play click:', error));
});
```

Browsers may block or defer audio until a user gesture. `play()` returns a promise
and rejects if Web Audio is unavailable or the audio context cannot resume.

## Reusable Icecast player

`scripts/player.js` defines the standalone `IcecastPlayer` class and the `IcecastStatusService` class
`scripts/main.js` configures the existing station and its constellation hook.
Load the class before your initialization script, using `defer` for both.

The four station buttons above the player select live (`/stream`),
247stream (`/stream2`, selected initially), chip (`/chip`), or chillout
(`/chill`) on `https://kaaos.radio`. Change URLs and Icecast mounts in
the `stations` map in `scripts/main.js`.
Four persistent `.radio-player` panels are created from `radioPlayerTemplate`,
each with its own audio element, controls, volume, and track history.
Selecting a station slides the contents inside the fixed `.player-container`:
selecting a station to the right moves the contents left, and vice versa.
Selection does not start or stop audio: a playing stream continues when its
panel is hidden. Use each station's Play/Pause control to manage playback;
multiple streams can play together, with a speaker icon on each playing station.
Each station remembers its volume. Inactive panels are inaccessible
to keyboard and screen-reader navigation. Reduced-motion preferences disable
the slide animation. Selecting the already-active station does nothing.
All stations use the existing Icecast status endpoint for now-playing titles.
A small speaker icon after a station label indicates actual playback, not
selection. It disappears when playback pauses, buffers, ends, or fails.
Call `radioPlayers.get('live').updateIsLive(true)` to mark a live broadcast:
its station button and player title turn red. Pass `false` to restore normal
colors. This flag is independent of playback and station selection.
Standalone players can provide an optional `stationButton` DOM element
to synchronize its live styling too.

To add a standalone player, copy the `.radio-player` markup from the template in `index.html`,
give its container a unique ID, and make the audio ID and volume input
ID unique (including the label's `for` and output's `for` attributes).
Keep the `data-player-*` attributes: controls are looked up only within
each container.

```js
const secondPlayer = new IcecastPlayer('#secondPlayer', {
    streamUrl: 'https://radio.example.org/live',
    statusUrl: 'https://radio.example.org/status-json.xsl',
    mount: '/live'
});
```

`streamUrl` is required. `statusUrl` is optional; omit it to disable
now-playing polling. `IcecastStatusService` in `scripts/player.js` shares
one request and one 10-second timer per status URL. All subscribed players
receive each response and select their own mount. Later subscribers receive
the latest cached status without another request. Destroying one player
leaves the others subscribed; destroying the last stops polling and aborts
any pending request. Calling `player.updateNowPlaying()` refreshes the shared
status for all players on that URL, unless a request is already pending.
Each player's `trackHistory` is an in-memory array of formatted song titles,
oldest first. The first detected song is included; repeated polls of the
same title are skipped. A song returning after another song is recorded again.
Access it with `radioPlayers.get('247stream').trackHistory`, for example.
Histories are independent per station and reset when the page reloads.

`mount` defaults to the stream URL's pathname; set it explicitly when a
proxy URL differs from the mount reported in Icecast's `listenurl`.
Cross-origin audio and status endpoints must allow browser access.

Optional `titleFormatter(title)` customizes titles, and
`beforePlay(audio)` connects a visualizer before playback. The site's
constellation hook supports all four station panels, reusing each audio
element's Web Audio source and keeping sources connected so simultaneous
streams remain audible and contribute to the animation.
Standalone players work independently without it.

Call `secondPlayer.destroy()` when removing a player to stop playback,
polling, requests, and event listeners.
Stopping playback (including `player.stop()`) clears buffered audio.
Starting playback reloads the stream to reconnect live rather than resuming
old buffered content. Audio preloading is disabled while stopped.

## Particle collisions

`MINIMUM_CONNECTION_RATIO` scales the connection distance to 25% of the
shorter viewport dimension, updating automatically as the viewport changes.
Audio levels extend this distance by up to 14%.

`PARTICLE_MIN_RATIO` and `PARTICLE_MAX_RATIO` in `scripts/constellation.js`
set base particle radii to 0.1%-0.25% of the shorter viewport dimension.
Resizing the window or changing orientation recalculates sizes. The existing
radius multiplier and audio-reactive pulsing still apply.

Nearby particles attract each other according to mass proportional to the
square of their base size. Gravity reaches up to four times the larger particle's
base size beyond the rendered edges and fades to zero at that limit.
`PARTICLE_GRAVITY_RANGE` controls that multiplier, and
`PARTICLE_GRAVITY_STRENGTH` controls the strength.

`PARTICLE_SPEED` in `scripts/constellation.js` scales initial particle
velocities. The default `2` doubles their original speed; `1` restores it.
Audio-reactive movement and radius-weighted collision speeds still apply.
The analyser's low-frequency energy is also used to estimate BPM after at
least five consistent beats. `estimatedBpm` is `null` until a reliable estimate
is available. Above `PARTICLE_BPM_THRESHOLD` (145), movement gets an additional
`estimatedBpm / 145` multiplier without changing stored velocities.
Silence or irregular timing clears the estimate. This is a heuristic:
half/double-tempo readings are possible, and simultaneous streams are analysed
as a mix rather than as individual tracks.

The constellation's `PARTICLE_COLLISION_ENABLED` flag in
`scripts/constellation.js` enables collision responses. Holes collide when
their rendered edges overlap, using the sum of their current radii, including
viewport scaling and audio-reactive growth. Overlapping holes are separated
until their edges touch. Approaching particles reflect across the tangent at
the contact point: head-on hits reverse direction, while glancing hits retain
their tangential motion. Already separating pairs are not bounced again.
Each reflected speed is multiplied by
`2 * otherRadius / (radius + otherRadius)`: smaller holes accelerate,
larger holes slow down, and equal-sized holes keep their speeds.
A velocity component with a magnitude above 2 or between 0 and 0.5 (exclusive)
eases toward magnitude 1 over one second using an inverse-square curve,
without changing its sign. Zero components stay at zero.

## Running tests

With Node.js and npm installed, run the tests from the project root:

```sh
npm test
```

This runs Node.js's built-in test runner (`node --test`). Tests use simulated
DOM controls and Icecast responses; no web server, browser, or live stream
is required.

To run only the player and station-switching tests:

```sh
node --test tests/player.test.js
```

The output shows passing and failing tests. A nonzero exit code means a test
failed.
