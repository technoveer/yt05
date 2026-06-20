const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const { promisify } = require('util');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config();

const app = express();
const execAsync = promisify(exec);

// Configuration
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TEMP_DIR = path.join(__dirname, 'temp');

// Create directories if they don't exist
[UPLOAD_DIR, TEMP_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});

// Middleware
app.use(cors());
app.use(express.json());

// Serve static files
app.use('/uploads', express.static(UPLOAD_DIR));

// Utility function to validate YouTube URL
function isValidYouTubeURL(url) {
    const youtubeRegex = /^(https?:\/\/)?(www\.)?(youtube|youtu|youtube-nocookie|music\.youtube)\.(com|be)\//;
    return youtubeRegex.test(url);
}

// Utility function to sanitize filename
function sanitizeFilename(filename) {
    return filename
        .replace(/[^a-zA-Z0-9_\-. ]/g, '_')
        .replace(/\s+/g, '_')
        .substring(0, 100);
}

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', message: 'Server is running' });
});

// Get video info endpoint
app.post('/api/video-info', async (req, res) => {
    try {
        const { url } = req.body;
        if (!url || !isValidYouTubeURL(url)) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        // NO COOKIES SETUP
        let stdout;
        try {
            const command = `yt-dlp --extractor-args "youtube:player-client=ios" --dump-json --no-warnings "${url}"`;
            const result = await execAsync(command, { timeout: 30000 });
            stdout = result.stdout;
        } catch (e) {
            console.warn('ios client failed, trying mweb...');
            const command = `yt-dlp --extractor-args "youtube:player-client=mweb" --dump-json --no-warnings "${url}"`;
            const result = await execAsync(command, { timeout: 30000 });
            stdout = result.stdout;
        }
        const videoInfo = JSON.parse(stdout);

        res.json({
            success: true,
            title: videoInfo.title || 'YouTube Audio',
            duration: videoInfo.duration || 0,
            thumbnail: videoInfo.thumbnail || '',
            videoId: videoInfo.id || '',
        });
    } catch (error) {
        console.error('Video info error:', error);
        res.status(500).json({ 
            error: 'Failed to fetch video information',
            details: error.message 
        });
    }
});

// Convert and download endpoint
app.post('/api/convert', async (req, res) => {
    const conversionId = uuidv4();
    const finalMp3 = path.join(UPLOAD_DIR, `${conversionId}.mp3`);

    try {
        const { url, title } = req.body;
        if (!url || !isValidYouTubeURL(url)) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        console.log(`[${conversionId}] Starting conversion for: ${url}`);
        
        // Try local yt-dlp first
        try {
            const downloadCommand = `yt-dlp --extractor-args "youtube:player-client=ios" -x --audio-format mp3 --audio-quality 192K --no-playlist --no-check-certificates --no-warnings -o "${UPLOAD_DIR}/${conversionId}.%(ext)s" "${url}"`;
            await execAsync(downloadCommand, { timeout: 300000 });
        } catch (localError) {
            console.warn(`[${conversionId}] Local yt-dlp failed, trying alternative client...`);
            // Fallback: Try "android" client if "ios" fails
            const fallbackCommand = `yt-dlp --extractor-args "youtube:player-client=android" -x --audio-format mp3 --audio-quality 192K --no-playlist --no-check-certificates --no-warnings -o "${UPLOAD_DIR}/${conversionId}.%(ext)s" "${url}"`;
            await execAsync(fallbackCommand, { timeout: 300000 });
        }

        // Verify file exists
        if (!fs.existsSync(finalMp3)) {
            throw new Error('Conversion failed: Output file not found');
        }

        const stats = fs.statSync(finalMp3);
        const filename = sanitizeFilename(title || 'audio') + '.mp3';

        res.json({
            success: true,
            downloadUrl: `/uploads/${conversionId}.mp3`,
            filename: filename,
            fileSize: stats.size,
            conversionId: conversionId,
        });

    } catch (error) {
        console.error(`[${conversionId}] ERROR:`, error);
        if (fs.existsSync(finalMp3)) fs.unlinkSync(finalMp3);
        
        res.status(500).json({ 
            error: 'Conversion failed',
            details: error.message
        });
    }
});

// Download endpoint
app.get('/api/download/:conversionId', (req, res) => {
    const { conversionId } = req.params;
    const { filename } = req.query;
    const filepath = path.join(UPLOAD_DIR, `${conversionId}.mp3`);

    if (!fs.existsSync(filepath)) {
        return res.status(404).json({ error: 'File not found' });
    }

    res.download(filepath, filename || 'audio.mp3');
});

// Start server
app.listen(PORT, async () => {
    console.log(`🚀 Backend running on port ${PORT}`);
    
    // Auto-update yt-dlp on startup
    try {
        await execAsync('yt-dlp -U');
        console.log('yt-dlp is up to date');
    } catch (e) {
        console.warn('yt-dlp update skipped');
    }
});
