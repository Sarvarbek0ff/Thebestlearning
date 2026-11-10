import { Router } from 'itty-router';
import { json, text } from 'itty-router';

const router = Router();

// ==================== UTILITIES ====================
const generateId = () => Math.random().toString(36).substring(2, 11);
const formatDate = () => new Date().toISOString();

// ==================== DATABASE FUNCTIONS ====================
async function getAllVideos(env) {
  const stored = await env.VIDEOS.get('all_videos');
  return stored ? JSON.parse(stored) : [];
}

async function saveVideo(env, video) {
  const videos = await getAllVideos(env);
  videos.push(video);
  await env.VIDEOS.put('all_videos', JSON.stringify(videos));
  return video;
}

async function getVideoById(env, videoId) {
  const videos = await getAllVideos(env);
  return videos.find(v => v.id === videoId);
}

async function getAllWords(env) {
  const stored = await env.WORDS.get('all_words');
  return stored ? JSON.parse(stored) : [];
}

async function saveWord(env, word) {
  const words = await getAllWords(env);
  words.push(word);
  await env.WORDS.put('all_words', JSON.stringify(words));
  return word;
}

async function updateWord(env, wordId, updates) {
  const words = await getAllWords(env);
  const word = words.find(w => w.id === wordId);
  if (word) {
    Object.assign(word, updates);
    await env.WORDS.put('all_words', JSON.stringify(words));
  }
  return word;
}

// ==================== TRANSLATION API ====================
async function translateText(text, targetLang = 'uz') {
  try {
    const response = await fetch('https://api.mymemory.translated.net/get', {
      method: 'GET',
      cf: { cacheTtl: 3600 }
    });

    const params = new URLSearchParams({
      q: text,
      langpair: `en|${targetLang}`
    });

    const url = `https://api.mymemory.translated.net/get?${params}`;
    const res = await fetch(url);
    const data = await res.json();

    return data.responseData?.translatedText || text;
  } catch (err) {
    console.error('Translation error:', err);
    return text;
  }
}

// ==================== VIDEO ROUTES ====================
router.post('/api/videos/upload', async (req, env) => {
  try {
    const formData = await req.formData();
    const file = formData.get('video');
    const title = formData.get('title') || 'Untitled';

    if (!file) {
      return json({ error: 'Video file required' }, { status: 400 });
    }

    const videoId = generateId();
    const buffer = await file.arrayBuffer();

    // Save to R2
    await env.VIDEO_BUCKET.put(`videos/${videoId}.mp4`, buffer, {
      httpMetadata: {
        contentType: 'video/mp4'
      }
    });

    const videoData = {
      id: videoId,
      title,
      filename: `${videoId}.mp4`,
      uploadedAt: formatDate(),
      size: file.size,
      captions: [],
      duration: 0
    };

    await saveVideo(env, videoData);

    return json({
      success: true,
      videoId,
      filename: videoData.filename,
      url: `https://video-learn-hub.yourdomain.com/videos/${videoId}.mp4`
    });
  } catch (err) {
    console.error('Upload error:', err);
    return json({ error: err.message }, { status: 500 });
  }
});

router.get('/api/videos', async (req, env) => {
  try {
    const videos = await getAllVideos(env);
    return json(videos);
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

router.get('/api/videos/:videoId', async (req, env) => {
  try {
    const video = await getVideoById(env, req.params.videoId);
    if (!video) {
      return json({ error: 'Video not found' }, { status: 404 });
    }
    return json(video);
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

router.post('/api/videos/:videoId/captions', async (req, env) => {
  try {
    const { videoId } = req.params;
    const body = await req.json();
    const { captions, language } = body;

    const video = await getVideoById(env, videoId);
    if (!video) {
      return json({ error: 'Video not found' }, { status: 404 });
    }

    video.captions = captions.map(cap => ({
      id: generateId(),
      startTime: cap.startTime,
      endTime: cap.endTime,
      text: cap.text,
      language: language || 'en'
    }));

    await saveVideo(env, video);
    return json({ success: true });
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

// ==================== TRANSLATION ROUTES ====================
router.post('/api/translate', async (req, env) => {
  try {
    const body = await req.json();
    const { text, targetLang } = body;

    const translation = await translateText(text, targetLang || 'uz');

    return json({
      text,
      translation,
      language: targetLang || 'uz'
    });
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

// ==================== WORD ROUTES ====================
router.post('/api/words', async (req, env) => {
  try {
    const body = await req.json();
    const { word, translation, videoId, context } = body;

    const wordData = {
      id: generateId(),
      word,
      translation,
      videoId,
      context,
      createdAt: formatDate(),
      reviewCount: 0,
      lastReviewed: null,
      difficulty: 1
    };

    await saveWord(env, wordData);
    return json({ success: true, wordId: wordData.id });
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

router.get('/api/words', async (req, env) => {
  try {
    const words = await getAllWords(env);
    return json(words);
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

router.post('/api/words/:wordId/review', async (req, env) => {
  try {
    const { wordId } = req.params;
    const body = await req.json();
    const { correct } = body;

    const words = await getAllWords(env);
    const word = words.find(w => w.id === wordId);

    if (!word) {
      return json({ error: 'Word not found' }, { status: 404 });
    }

    word.reviewCount++;
    word.lastReviewed = formatDate();
    if (!correct) word.difficulty++;

    await updateWord(env, wordId, {
      reviewCount: word.reviewCount,
      lastReviewed: word.lastReviewed,
      difficulty: word.difficulty
    });

    return json({ success: true });
  } catch (err) {
    return json({ error: err.message }, { status: 500 });
  }
});

// ==================== VIDEO FILE SERVING ====================
router.get('/videos/:videoId', async (req, env) => {
  try {
    const { videoId } = req.params;
    const object = await env.VIDEO_BUCKET.get(`videos/${videoId}.mp4`);

    if (!object) {
      return new Response('Video not found', { status: 404 });
    }

    return new Response(object.body, {
      headers: {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'public, max-age=86400'
      }
    });
  } catch (err) {
    return new Response('Error fetching video', { status: 500 });
  }
});

// ==================== STATIC FILES ====================
router.get('/', () => {
  return new Response(getIndexHTML(), {
    headers: { 'Content-Type': 'text/html' }
  });
});

router.get('/styles.css', () => {
  return new Response(getStyles(), {
    headers: { 'Content-Type': 'text/css' }
  });
});

router.get('/app.js', () => {
  return new Response(getAppJS(), {
    headers: { 'Content-Type': 'application/javascript' }
  });
});

// ==================== 404 HANDLER ====================
router.all('*', () => {
  return json({ error: 'Not Found' }, { status: 404 });
});

// ==================== MAIN HANDLER ====================
export default {
  fetch: router.handle,
  scheduled: async (event, env, ctx) => {
    // Clean old data daily
    const videos = await getAllVideos(env);
    const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const filtered = videos.filter(v => new Date(v.uploadedAt) > oneMonthAgo);
    await env.VIDEOS.put('all_videos', JSON.stringify(filtered));
  }
};

// ==================== HTML CONTENT ====================
function getIndexHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>🎓 Video Learn Hub - Learn Languages from Videos</title>
    <link rel="stylesheet" href="/styles.css">
</head>
<body>
    <nav class="navbar">
        <div class="container">
            <h1 class="logo">🎓 Video Learn Hub</h1>
            <ul class="nav-links">
                <li data-page="home" class="nav-item active">Home</li>
                <li data-page="dictionary" class="nav-item">Dictionary</li>
                <li data-page="flashcards" class="nav-item">Flashcards</li>
            </ul>
        </div>
    </nav>

    <main class="main-content">
        <div class="container">
            <!-- HOME PAGE -->
            <div id="home-page" class="page active">
                <div class="upload-section">
                    <h2>📹 Upload Video</h2>
                    <input type="text" id="videoTitle" placeholder="Video title (optional)">
                    <input type="file" id="videoFile" accept="video/*">
                    <button id="uploadBtn" class="btn btn-primary">Upload</button>
                    <p id="uploadStatus"></p>
                </div>

                <div class="videos-list">
                    <h2>Your Videos</h2>
                    <div id="videosList" class="grid"></div>
                </div>
            </div>

            <!-- PLAYER PAGE -->
            <div id="player-page" class="page">
                <button class="back-btn" onclick="goHome()">← Back</button>
                <div class="player-layout">
                    <div class="video-section">
                        <h2 id="videoTitle2"></h2>
                        <video id="videoPlayer" width="100%" controls></video>
                        <div class="captions-list">
                            <h3>Captions</h3>
                            <div id="captionsList"></div>
                        </div>
                    </div>
                    <div class="translation-section">
                        <div id="translationBox"></div>
                    </div>
                </div>
            </div>

            <!-- DICTIONARY PAGE -->
            <div id="dictionary-page" class="page">
                <h2>📚 Your Words Dictionary</h2>
                <div class="controls">
                    <input type="text" id="searchInput" placeholder="Search words..." class="search-input">
                    <select id="sortSelect" class="sort-select">
                        <option value="createdAt">Recently Added</option>
                        <option value="difficulty">Difficulty</option>
                        <option value="reviewCount">Review Count</option>
                    </select>
                </div>
                <div class="stats">
                    <div class="stat">
                        <span>Total Words:</span>
                        <strong id="totalWords">0</strong>
                    </div>
                    <div class="stat">
                        <span>Total Reviews:</span>
                        <strong id="totalReviews">0</strong>
                    </div>
                </div>
                <div id="wordsList" class="words-table"></div>
            </div>

            <!-- FLASHCARDS PAGE -->
            <div id="flashcards-page" class="page">
                <h2>📚 Flashcard Quiz</h2>
                <div class="progress-bar">
                    <div id="progressBar" class="progress"></div>
                </div>
                <p id="progressText" class="progress-text">0 / 0</p>

                <div class="flashcard-wrapper">
                    <div id="flashcard" class="flashcard">
                        <div class="flashcard-inner">
                            <div class="flashcard-front">
                                <p class="label">Guess the word</p>
                                <h1 id="cardTranslation"></h1>
                                <p class="hint">Click to reveal</p>
                            </div>
                            <div class="flashcard-back">
                                <p class="label">Answer</p>
                                <h1 id="cardWord"></h1>
                                <p id="cardContext" class="context"></p>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="stats-display">
                    <div class="stat correct">✅ <span id="correctCount">0</span></div>
                    <div class="stat incorrect">❌ <span id="incorrectCount">0</span></div>
                </div>

                <div class="button-group">
                    <button id="prevBtn" class="btn btn-secondary">← Previous</button>
                    <button id="wrongBtn" class="btn btn-danger">Don't Know ❌</button>
                    <button id="correctBtn" class="btn btn-success">Got It ✅</button>
                    <button id="skipBtn" class="btn btn-secondary">Skip →</button>
                </div>
            </div>
        </div>
    </main>

    <script src="/app.js"></script>
</body>
</html>`;
}

function getStyles() {
  return `* {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
}

body {
    font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    min-height: 100vh;
    color: #333;
}

.navbar {
    background: rgba(0, 0, 0, 0.8);
    padding: 1rem 0;
    position: sticky;
    top: 0;
    z-index: 100;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
}

.navbar .container {
    max-width: 1200px;
    margin: 0 auto;
    padding: 0 2rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
}

.logo {
    color: #fff;
    font-size: 1.5rem;
    font-weight: bold;
}

.nav-links {
    display: flex;
    list-style: none;
    gap: 2rem;
}

.nav-item {
    color: #ccc;
    cursor: pointer;
    transition: all 0.3s;
    padding: 0.5rem 1rem;
    border-radius: 4px;
}

.nav-item:hover,
.nav-item.active {
    color: #fff;
    background: rgba(102, 126, 234, 0.3);
}

.container {
    max-width: 1200px;
    margin: 0 auto;
    padding: 0 2rem;
}

.main-content {
    padding: 2rem 0;
    min-height: calc(100vh - 70px);
}

.page {
    display: none;
    background: white;
    padding: 2rem;
    border-radius: 12px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.1);
}

.page.active {
    display: block;
}

.upload-section {
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    padding: 2rem;
    border-radius: 12px;
    margin-bottom: 2rem;
    color: white;
}

.upload-section h2 {
    margin-bottom: 1rem;
}

.upload-section input,
.upload-section button {
    width: 100%;
    padding: 0.75rem;
    margin-bottom: 1rem;
    border: none;
    border-radius: 6px;
    font-size: 1rem;
}

.btn {
    padding: 0.75rem 1.5rem;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    font-size: 1rem;
    font-weight: bold;
    transition: all 0.3s;
}

.btn-primary {
    background: #667eea;
    color: white;
}

.btn-primary:hover {
    background: #764ba2;
    transform: scale(1.05);
}

.btn-secondary {
    background: #999;
    color: white;
}

.btn-secondary:hover {
    background: #777;
}

.btn-success {
    background: #4caf50;
    color: white;
}

.btn-success:hover {
    background: #45a049;
}

.btn-danger {
    background: #f44336;
    color: white;
}

.btn-danger:hover {
    background: #da190b;
}

.grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: 1.5rem;
}

.video-card {
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    border-radius: 12px;
    overflow: hidden;
    cursor: pointer;
    transition: all 0.3s;
    color: white;
}

.video-card:hover {
    transform: translateY(-5px);
    box-shadow: 0 12px 24px rgba(102, 126, 234, 0.3);
}

.video-thumbnail {
    width: 100%;
    aspect-ratio: 16/9;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.2);
    font-size: 3rem;
}

.video-card h3 {
    padding: 1rem;
    font-size: 1.1rem;
}

.video-card p {
    padding: 0 1rem 1rem;
    font-size: 0.9rem;
    opacity: 0.9;
}

.player-layout {
    display: grid;
    grid-template-columns: 2fr 1fr;
    gap: 2rem;
}

.video-section video {
    width: 100%;
    border-radius: 8px;
    margin-bottom: 1.5rem;
}

.captions-list {
    background: #f5f5f5;
    padding: 1.5rem;
    border-radius: 8px;
    max-height: 400px;
    overflow-y: auto;
}

.caption-item {
    padding: 0.75rem;
    margin-bottom: 0.5rem;
    background: white;
    border-left: 4px solid #ddd;
    cursor: pointer;
    transition: all 0.3s;
    border-radius: 4px;
}

.caption-item:hover {
    background: #f0f0f0;
    border-left-color: #667eea;
}

.caption-item.active {
    background: #e8eaf6;
    border-left-color: #667eea;
    font-weight: bold;
}

.translation-section {
    background: #f9f9f9;
    padding: 1.5rem;
    border-radius: 8px;
}

.caption-text,
.translation-text {
    font-size: 1.1rem;
    line-height: 1.6;
    color: #333;
    padding: 1rem;
    background: white;
    border-radius: 6px;
    margin-bottom: 1rem;
}

.words-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
}

.word-btn {
    background: white;
    border: 2px solid #ddd;
    padding: 0.5rem 1rem;
    border-radius: 20px;
    cursor: pointer;
    transition: all 0.3s;
}

.word-btn:hover {
    border-color: #667eea;
}

.word-btn.selected {
    background: #667eea;
    color: white;
}

.controls {
    display: flex;
    gap: 1rem;
    margin-bottom: 2rem;
}

.search-input,
.sort-select {
    padding: 0.75rem;
    border: 2px solid #ddd;
    border-radius: 6px;
    flex: 1;
}

.stats {
    display: flex;
    gap: 2rem;
    margin-bottom: 2rem;
}

.stat {
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    color: white;
    padding: 1rem 2rem;
    border-radius: 8px;
    flex: 1;
}

.words-table {
    overflow-x: auto;
}

table {
    width: 100%;
    border-collapse: collapse;
}

table th {
    padding: 1rem;
    text-align: left;
    background: #f5f5f5;
    border-bottom: 2px solid #ddd;
}

table td {
    padding: 1rem;
    border-bottom: 1px solid #eee;
}

.progress-bar {
    width: 100%;
    height: 8px;
    background: #eee;
    border-radius: 4px;
    margin-bottom: 1rem;
    overflow: hidden;
}

.progress {
    height: 100%;
    background: linear-gradient(90deg, #667eea 0%, #764ba2 100%);
}

.flashcard-wrapper {
    perspective: 1000px;
    margin: 2rem 0;
    min-height: 300px;
    display: flex;
    align-items: center;
}

.flashcard {
    width: 100%;
    height: 300px;
    cursor: pointer;
    position: relative;
    transition: transform 0.6s;
    transform-style: preserve-3d;
}

.flashcard.flipped {
    transform: rotateY(180deg);
}

.flashcard-inner {
    position: relative;
    width: 100%;
    height: 100%;
    text-align: center;
    transform-style: preserve-3d;
}

.flashcard-front,
.flashcard-back {
    position: absolute;
    width: 100%;
    height: 100%;
    backface-visibility: hidden;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 2rem;
    border-radius: 12px;
}

.flashcard-front {
    background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
    color: white;
}

.flashcard-back {
    background: linear-gradient(135deg, #764ba2 0%, #667eea 100%);
    color: white;
    transform: rotateY(180deg);
}

.flashcard h1 {
    font-size: 2.5rem;
    margin: 1rem 0;
}

.button-group {
    display: flex;
    gap: 1rem;
    flex-wrap: wrap;
}

.back-btn {
    background: #667eea;
    color: white;
    border: none;
    padding: 0.75rem 1.5rem;
    border-radius: 6px;
    cursor: pointer;
    margin-bottom: 1.5rem;
}

@media (max-width: 768px) {
    .player-layout {
        grid-template-columns: 1fr;
    }
    .stats {
        flex-direction: column;
    }
    .nav-links {
        gap: 1rem;
    }
}`;
}

function getAppJS() {
  return `const API_URL = 'https://your-workers-url.workers.dev';
let currentPage = 'home';
let currentVideo = null;
let currentWordIndex = 0;
let flashcardStats = { correct: 0, incorrect: 0 };
let allWords = [];

// ==================== PAGE NAVIGATION ====================
document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', (e) => {
        const page = e.target.dataset.page;
        goToPage(page);
    });
});

function goToPage(page) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));

    const pageEl = document.getElementById(page + '-page');
    const navItem = document.querySelector('[data-page="' + page + '"]');

    if (pageEl) pageEl.classList.add('active');
    if (navItem) navItem.classList.add('active');

    currentPage = page;

    if (page === 'home') loadVideos();
    if (page === 'dictionary') loadDictionary();
    if (page === 'flashcards') loadFlashcards();
}

function goHome() {
    goToPage('home');
}

// ==================== VIDEO MANAGEMENT ====================
document.getElementById('uploadBtn').addEventListener('click', uploadVideo);

async function uploadVideo() {
    const file = document.getElementById('videoFile').files[0];
    const title = document.getElementById('videoTitle').value || 'Untitled';
    const status = document.getElementById('uploadStatus');

    if (!file) {
        status.textContent = '❌ Please select a video file';
        return;
    }

    status.textContent = '⏳ Uploading...';

    try {
        const formData = new FormData();
        formData.append('video', file);
        formData.append('title', title);

        const res = await fetch(API_URL + '/api/videos/upload', {
            method: 'POST',
            body: formData
        });

        const data = await res.json();

        if (data.success) {
            status.textContent = '✅ Video uploaded successfully!';
            document.getElementById('videoFile').value = '';
            document.getElementById('videoTitle').value = '';
            setTimeout(() => loadVideos(), 1000);
        } else {
            status.textContent = '❌ ' + (data.error || 'Upload failed');
        }
    } catch (err) {
        status.textContent = '❌ Error: ' + err.message;
    }
}

async function loadVideos() {
    try {
        const res = await fetch(API_URL + '/api/videos');
        const videos = await res.json();

        const list = document.getElementById('videosList');
        list.innerHTML = '';

        if (videos.length === 0) {
            list.innerHTML = '<p style="grid-column: 1/-1; text-align: center; color: #999;">No videos yet. Upload one to get started!</p>';
            return;
        }

        videos.forEach(video => {
            const card = document.createElement('div');
            card.className = 'video-card';
            card.innerHTML = '<div class="video-thumbnail">▶️</div><h3>' + video.title + '</h3><p>' + new Date(video.uploadedAt).toLocaleDateString() + '</p>';
            card.onclick = () => playVideo(video.id);
            list.appendChild(card);
        });
    } catch (err) {
        console.error('Error loading videos:', err);
    }
}

function playVideo(videoId) {
    currentVideo = videoId;

    document.getElementById('home-page').classList.remove('active');
    document.getElementById('player-page').classList.add('active');

    fetch(API_URL + '/api/videos/' + videoId)
        .then(r => r.json())
        .then(video => {
            document.getElementById('videoTitle2').textContent = video.title;
            document.getElementById('videoPlayer').src = API_URL + '/videos/' + videoId;

            const captionsList = document.getElementById('captionsList');
            captionsList.innerHTML = '';

            video.captions.forEach(cap => {
                const item = document.createElement('div');
                item.className = 'caption-item';
                item.textContent = cap.text;
                item.onclick = () => showCaption(cap);
                captionsList.appendChild(item);
            });
        });
}

async function showCaption(caption) {
    document.querySelectorAll('.caption-item').forEach(item => item.classList.remove('active'));
    event.target.classList.add('active');

    const res = await fetch(API_URL + '/api/translate', {
        method: 'POST',
        body: JSON.stringify({
            text: caption.text,
            targetLang: 'uz'
        })
    });

    const data = await res.json();

    const box = document.getElementById('translationBox');
    box.innerHTML = '<div class="caption-display"><h3>Original</h3><p class="caption-text">' + caption.text + '</p></div><div class="translation-display"><h3>Translation</h3><p class="translation-text">' + data.translation + '</p><div class="words-grid">' + caption.text.split(/\\s+/).map((word, i) => '<button class="word-btn" onclick="addWord(\\'\\'' + word + '\\'\\')">' + word + '</button>').join('') + '</div></div>';
}

async function addWord(word) {
    const res = await fetch(API_URL + '/api/translate', {
        method: 'POST',
        body: JSON.stringify({ text: word, targetLang: 'uz' })
    });

    const data = await res.json();

    await fetch(API_URL + '/api/words', {
        method: 'POST',
        body: JSON.stringify({
            word,
            translation: data.translation,
            videoId: currentVideo,
            context: ''
        })
    });

    alert('Word added to dictionary!');
}

// ==================== DICTIONARY ====================
async function loadDictionary() {
    const res = await fetch(API_URL + '/api/words');
    allWords = await res.json();

    document.getElementById('totalWords').textContent = allWords.length;
    document.getElementById('totalReviews').textContent = allWords.reduce((sum, w) => sum + w.reviewCount, 0);

    renderDictionary();
}

function renderDictionary() {
    const search = document.getElementById('searchInput').value.toLowerCase();
    const sort = document.getElementById('sortSelect').value;

    let filtered = allWords.filter(w =>
        w.word.toLowerCase().includes(search) ||
        w.translation.toLowerCase().includes(search)
    );

    filtered.sort((a, b) => {
        if (sort === 'difficulty') return (b.difficulty || 1) - (a.difficulty || 1);
        if (sort === 'reviewCount') return b.reviewCount - a.reviewCount;
        return new Date(b.createdAt) - new Date(a.createdAt);
    });

    const list = document.getElementById('wordsList');
    list.innerHTML = '<table><thead><tr><th>Word</th><th>Translation</th><th>Reviews</th></tr></thead><tbody>' + filtered.map(w => '<tr><td>' + w.word + '</td><td>' + w.translation + '</td><td>' + w.reviewCount + '</td></tr>').join('') + '</tbody></table>';
}

document.getElementById('searchInput').addEventListener('input', renderDictionary);
document.getElementById('sortSelect').addEventListener('change', renderDictionary);

// ==================== FLASHCARDS ====================
async function loadFlashcards() {
    const res = await fetch(API_URL + '/api/words');
    allWords = await res.json();

    if (allWords.length === 0) {
        document.getElementById('translationBox').innerHTML = '<p>No words to practice. Add words from videos first!</p>';
        return;
    }

    allWords.sort((a, b) => (b.difficulty || 1) - (a.difficulty || 1));
    currentWordIndex = 0;
    flashcardStats = { correct: 0, incorrect: 0 };
    showFlashcard();
}

function showFlashcard() {
    if (allWords.length === 0) return;

    const word = allWords[currentWordIndex];
    const progress = ((currentWordIndex + 1) / allWords.length) * 100;

    document.getElementById('progressBar').style.width = progress + '%';
    document.getElementById('progressText').textContent = (currentWordIndex + 1) + ' / ' + allWords.length;
    document.getElementById('cardTranslation').textContent = word.translation;
    document.getElementById('cardWord').textContent = word.word;
    document.getElementById('cardContext').textContent = '"' + word.context + '"';
    document.getElementById('correctCount').textContent = flashcardStats.correct;
    document.getElementById('incorrectCount').textContent = flashcardStats.incorrect;

    document.getElementById('flashcard').classList.remove('flipped');
}

document.getElementById('flashcard').addEventListener('click', () => {
    document.getElementById('flashcard').classList.toggle('flipped');
});

document.getElementById('correctBtn').addEventListener('click', async () => {
    const word = allWords[currentWordIndex];
    await fetch(API_URL + '/api/words/' + word.id + '/review', {
        method: 'POST',
        body: JSON.stringify({ correct: true })
    });
    flashcardStats.correct++;
    nextFlashcard();
});

document.getElementById('wrongBtn').addEventListener('click', async () => {
    const word = allWords[currentWordIndex];
    await fetch(API_URL + '/api/words/' + word.id + '/review', {
        method: 'POST',
        body: JSON.stringify({ correct: false })
    });
    flashcardStats.incorrect++;
    nextFlashcard();
});

document.getElementById('skipBtn').addEventListener('click', nextFlashcard);

document.getElementById('prevBtn').addEventListener('click', () => {
    if (currentWordIndex > 0) {
        currentWordIndex--;
        showFlashcard();
    }
});

function nextFlashcard() {
    if (currentWordIndex < allWords.length - 1) {
        currentWordIndex++;
        showFlashcard();
    } else {
        alert('Quiz finished!\\nCorrect: ' + flashcardStats.correct + '\\nIncorrect: ' + flashcardStats.incorrect);
        loadFlashcards();
    }
}

// Initialize
loadVideos();`;
}
