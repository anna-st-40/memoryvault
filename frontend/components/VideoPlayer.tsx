'use client';

import { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';

interface VideoPlayerProps {
    videoPath: string;
    currentTime: number;
    onTimeUpdate: (time: number) => void;
}

export interface VideoPlayerRef {
    togglePlayPause: () => void;
    /**
     * Start time in seconds of the frame on screen. More exact than the
     * playhead (currentTime), which can be anywhere within that frame.
     */
    getFrameTime: () => number | null;
}

const VideoPlayer = forwardRef<VideoPlayerRef, VideoPlayerProps>(function VideoPlayer(
    {
        videoPath,
        currentTime,
        onTimeUpdate,
    },
    ref
) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const lastSeekRef = useRef<number>(0);
    const isSeekingRef = useRef<boolean>(false);
    const lastExternalTimeRef = useRef<number>(0);
    const presentedFrameTimeRef = useRef<number | null>(null);

    // Note the timestamp of each frame as it is shown, including after a seek
    // while paused.
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !('requestVideoFrameCallback' in video)) return;
        let handle: number;
        const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
            presentedFrameTimeRef.current = metadata.mediaTime;
            handle = video.requestVideoFrameCallback(onFrame);
        };
        handle = video.requestVideoFrameCallback(onFrame);
        return () => {
            video.cancelVideoFrameCallback(handle);
            presentedFrameTimeRef.current = null;
        };
    }, [videoPath]);

    // Handle external time changes (from transcript segment clicks)
    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        // Only seek if the difference is significant (more than 0.5 seconds)
        // and if the currentTime actually changed from external source
        const timeDiff = Math.abs(video.currentTime - currentTime);
        const isExternalChange = currentTime !== lastExternalTimeRef.current;

        if (timeDiff > 0.5 && isExternalChange && Date.now() - lastSeekRef.current > 500) {
            isSeekingRef.current = true;
            video.currentTime = currentTime;
            lastSeekRef.current = Date.now();
            lastExternalTimeRef.current = currentTime;
        }
    }, [currentTime]);

    const handleTimeUpdate = () => {
        const video = videoRef.current;
        if (video && !isSeekingRef.current) {
            onTimeUpdate(video.currentTime);
        }
    };

    const handleSeeked = () => {
        isSeekingRef.current = false;
        const video = videoRef.current;
        if (video) {
            onTimeUpdate(video.currentTime);
        }
    };

    useImperativeHandle(ref, () => ({
        togglePlayPause: () => {
            const video = videoRef.current;
            if (video) {
                if (video.paused) {
                    video.play();
                } else {
                    video.pause();
                }
            }
        },
        // Browsers without requestVideoFrameCallback: a paused player shows
        // the frame that started last before currentTime, which the backend
        // picks out too.
        getFrameTime: () => presentedFrameTimeRef.current ?? videoRef.current?.currentTime ?? null,
    }));

    return (
        // Fixed 16:9 frame: portrait videos fit inside it with black bars on
        // the sides instead of growing as tall as their width would make them.
        <div className="relative aspect-video overflow-hidden rounded-lg border border-zinc-200 bg-black shadow-lg dark:border-zinc-800">
            <video
                ref={videoRef}
                controls
                className="absolute inset-0 h-full w-full object-contain"
                onTimeUpdate={handleTimeUpdate}
                onSeeked={handleSeeked}
                onError={(e) => {
                    console.error('Video playback error:', e);
                }}
            >
                <source src={videoPath} type="video/mp4" />
                <source src={videoPath} type="video/quicktime" />
                <source src={videoPath} type="video/x-msvideo" />
                <source src={videoPath} type="video/x-matroska" />
                Your browser does not support the video tag.
            </video>
        </div>
    );
});

export default VideoPlayer;
