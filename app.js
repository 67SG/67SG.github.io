(()=>{
  const $ = id => document.getElementById(id);
  const video = $("video");
  const canvas = $("workCanvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let stream = null;
  let running = false;
  let timer = null;
  let busy = false;
  let latched = false;
  let misses = 0;
  let lastAlert = 0;
  const templates = [];
  const targets = window.TARGET_IMAGES || [];

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, ch => ({
      "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
    }[ch]));
  }

  function log(message, hit = false) {
    const box = $("log");
    const empty = box.querySelector(".empty");
    if (empty) empty.remove();
    const item = document.createElement("div");
    item.className = "log-entry";
    item.innerHTML = `<span class="muted">${new Date().toLocaleTimeString()}</span>　${hit ? "<strong>命中</strong>" : "记录"}　${escapeHTML(message)}`;
    box.prepend(item);
  }

  function setStatus(message, active = false) {
    $("statusText").textContent = message;
    $("statusDot").classList.toggle("active", active);
  }

  function speak() {
    if (!$('voiceEnabled').checked || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance($('voiceText').value || "检测到测谎仪");
    utterance.lang = "zh-CN";
    window.speechSynthesis.speak(utterance);
  }

  function trigger(templateName) {
    const now = Date.now();
    if (latched || now - lastAlert < 5000) return;
    latched = true;
    misses = 0;
    lastAlert = now;
    log(`图像匹配：${templateName}`, true);
    speak();
  }

  function sampleGray(data, frameWidth, x, y, width, height, sampleSize = 24) {
    const result = new Uint8Array(sampleSize * sampleSize);
    for (let sy = 0; sy < sampleSize; sy++) {
      for (let sx = 0; sx < sampleSize; sx++) {
        const px = x + Math.min(width - 1, Math.floor((sx + 0.5) * width / sampleSize));
        const py = y + Math.min(height - 1, Math.floor((sy + 0.5) * height / sampleSize));
        const offset = (py * frameWidth + px) * 4;
        result[sy * sampleSize + sx] = Math.round(
          0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2]
        );
      }
    }
    return result;
  }

  function similarity(a, b) {
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference += Math.abs(a[i] - b[i]);
    return 1 - difference / (a.length * 255);
  }

  function scanFullFrame() {
    if (!$('imageEnabled').checked || templates.length === 0) return null;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return null;

    // 直接把完整视频帧绘制到 Canvas，不进行裁剪。
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.drawImage(video, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const threshold = Number($('threshold').value);

    for (const template of templates) {
      for (const scale of [0.9, 1.0, 1.1]) {
        const targetWidth = Math.round(template.width * scale);
        const targetHeight = Math.round(template.height * scale);
        if (targetWidth < 8 || targetHeight < 8 || targetWidth > width || targetHeight > height) continue;

        const stepX = Math.max(8, Math.floor(targetWidth / 2));
        const stepY = Math.max(8, Math.floor(targetHeight / 2));
        for (let y = 0; y <= height - targetHeight; y += stepY) {
          for (let x = 0; x <= width - targetWidth; x += stepX) {
            const candidate = sampleGray(pixels, width, x, y, targetWidth, targetHeight);
            if (similarity(template.gray, candidate) >= threshold) return template.name;
          }
        }
      }
    }
    return null;
  }

  async function loadTemplates() {
    const list = $('templateList');
    if (!targets.length) {
      list.innerHTML = '<span class="muted">尚未配置模板，请编辑 config.js。</span>';
      return;
    }

    for (const item of targets) {
      const card = document.createElement('div');
      card.className = 'template-item';
      list.append(card);
      try {
        const image = new Image();
        image.src = item.path;
        await image.decode();

        const thumb = document.createElement('canvas');
        thumb.width = thumb.height = 24;
        const thumbContext = thumb.getContext('2d', { willReadFrequently: true });
        thumbContext.drawImage(image, 0, 0, 24, 24);
        const rgba = thumbContext.getImageData(0, 0, 24, 24).data;
        const gray = new Uint8Array(24 * 24);
        for (let i = 0; i < gray.length; i++) {
          gray[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
        }

        const name = item.name || item.path;
        templates.push({ name, path: item.path, width: image.naturalWidth, height: image.naturalHeight, gray });
        card.innerHTML = `<img src="${escapeHTML(item.path)}" alt=""><div>${escapeHTML(name)}</div>`;
      } catch (error) {
        card.textContent = `模板加载失败：${item.path}`;
        log(`模板加载失败：${item.path}（${error.message}）`);
      }
    }
  }

  async function detect() {
    if (!running || busy || video.readyState < 2) return;
    busy = true;
    try {
      const match = scanFullFrame();
      if (match) {
        trigger(match);
        misses = 0;
      } else if (latched && ++misses >= 4) {
        latched = false;
        log('目标已连续多次未出现，重新允许提醒');
      }
      $('fpsText').textContent = `捕获 ${video.videoWidth}×${video.videoHeight} · 全画面匹配 · 模板 ${templates.length} 张`;
    } catch (error) {
      log(`检测异常：${error.message}`);
      if (error.name === 'SecurityError') stop();
    } finally {
      busy = false;
    }
  }

  async function start() {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
      video.srcObject = stream;
      await video.play();
      running = true;
      $('startBtn').disabled = true;
      $('stopBtn').disabled = false;
      stream.getVideoTracks()[0].addEventListener('ended', stop);
      setStatus('正在监测共享画面', true);
      log('屏幕捕获开始，使用完整画面进行图像匹配');
      timer = setInterval(detect, 200);
    } catch (error) {
      setStatus('无法开始屏幕捕获');
      log(error.message);
    }
  }

  function stop() {
    running = false;
    clearInterval(timer);
    timer = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    $('startBtn').disabled = false;
    $('stopBtn').disabled = true;
    setStatus('已停止监测');
    log('监测停止');
  }

  $('startBtn').addEventListener('click', start);
  $('stopBtn').addEventListener('click', stop);
  $('threshold').addEventListener('input', event => {
    $('thresholdValue').textContent = Number(event.target.value).toFixed(2);
  });
  $('testVoiceBtn').addEventListener('click', speak);
  $('clearLogBtn').addEventListener('click', () => {
    $('log').innerHTML = '<div class="empty">暂无检测记录</div>';
  });

  loadTemplates();
})();
