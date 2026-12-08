importScripts("demuxer_mp4.js", "renderer_2d.js", "renderer_webgl.js", "renderer_webgpu.js");

// Status UI. Messages are batched per animation frame.
let pendingStatus = null;

function setStatus(type, message) {
  if (pendingStatus) {
    pendingStatus[type] = message;
  } else {
    pendingStatus = {[type]: message};
    self.requestAnimationFrame(statusAnimationFrame);
  }
}

function statusAnimationFrame() {
  self.postMessage(pendingStatus);
  pendingStatus = null;
}

// Rendering. Drawing is limited to once per animation frame.
let renderer = null;
let pendingFrame = null;
let startTime = null;
let frameCount = 0;

function renderFrame(frame) {
  if (!pendingFrame) {
    // Schedule rendering in the next animation frame.
    requestAnimationFrame(renderAnimationFrame);
  } else {
    // Close the current pending frame before replacing it.
    pendingFrame.close();
  }
  // Set or replace the pending frame.
  pendingFrame = frame;
}

function renderAnimationFrame() {
  renderer.draw(pendingFrame);
  pendingFrame = null;
}

// Startup.
function start({dataUri, rendererName, canvas, repeat = 1, accel = "prefer-hardware"}) {
  // Pick a renderer to use.
  switch (rendererName) {
    case "2d":
      renderer = new Canvas2DRenderer(canvas);
      break;
    case "webgl":
      renderer = new WebGLRenderer(rendererName, canvas);
      break;
    case "webgl2":
      renderer = new WebGLRenderer(rendererName, canvas);
      break;
    case "webgpu":
      renderer = new WebGPURenderer(canvas);
      break;
  }

  // Frames output per one-second bucket, starting at the first output frame.
  const perSecond = [];
  let totalFrames = 0;

  // Set up a VideoDecoder.
  const decoder = new VideoDecoder({
    output(frame) {
      // Update statistics.
      if (startTime == null) {
        startTime = performance.now();
      } else {
        const elapsed = (performance.now() - startTime) / 1000;
        const fps = ++frameCount / elapsed;
        setStatus("render", `${fps.toFixed(0)} fps`);
      }
      const second = Math.floor((performance.now() - startTime) / 1000);
      perSecond[second] = (perSecond[second] || 0) + 1;
      totalFrames++;

      // Schedule the frame to be rendered (or just release it when rendering is off).
      if (rendererName === "none") {
        frame.close();
      } else {
        renderFrame(frame);
      }
    },
    error(e) {
      setStatus("decode", e);
    }
  });

  // Fetch and demux the media data.
  const chunks = [];
  const demuxer = new MP4Demuxer(dataUri, {
    onConfig(config) {
      setStatus("decode", `${config.codec} @ ${config.codedWidth}x${config.codedHeight}`);
      config.hardwareAcceleration = accel;
      decoder.configure(config);
    },
    onChunk(chunk) {
      chunks.push(chunk);
      decoder.decode(chunk);
    },
    onEndOfStream() {
      // Feed the same stream again (repeat - 1 times) without flushing or resetting the decoder,
      // so decoder re-initialization is not part of the measurement.
      const passLength = Math.max(...chunks.map(c => c.timestamp + c.duration));
      for (let pass = 1; pass < repeat; pass++) {
        for (const c of chunks) {
          const data = new Uint8Array(c.byteLength);
          c.copyTo(data);
          decoder.decode(new EncodedVideoChunk({
            type: c.type, timestamp: c.timestamp + pass * passLength, duration: c.duration, data
          }));
        }
      }
      decoder.flush().then(() => {
        // Steady-state fps: drop the first two seconds (start-up ramp: fetch/demux overlap, measured ~1.5 s) and the last, partial second.
        const steady = perSecond.slice(2, -1);
        const fps_mid = steady.length ? steady.reduce((a, b) => a + b, 0) / steady.length : null;
        self.postMessage({result: {frames: totalFrames, repeat, seconds: perSecond, fps_mid}});
      });
    },
    setStatus
  });
}

// Listen for the start request.
self.addEventListener("message", message => start(message.data), {once: true});
