# Eclipse sample

Tiltup's built-in Eclipse.mp4 is an original procedural animation. The local renderer
[eclipse.py](eclipse.py) generates every frame from mathematical primitives, seeded
noise and six layers of mountain silhouettes. The inset is a second rendering of the
same event. There is no recorded footage, external artwork, likeness, music or audio.

The internal paths rally.mp4 and rally.jpg remain stable for the packaging rules.
They now contain the eclipse and a clean landscape backdrop. An older robot sample
used the same two file names. Where it came from was never settled, so it is not in
these files, and copies of it from old builds should not be shared.

## Reproduction

Run Python 3.12 with NumPy 2.5.5, Pillow 12.3.0 and FFmpeg 9 with libx264 available.
From this directory, run the following command to rebuild the MP4 and both landscape
backgrounds. They are checked in, so the editor does not need these tools.

    python eclipse.py

The source is silent H.264, 1920 × 1080, 30 fps, 240 frames. The inset starts at
(112, 737) and measures 361 × 272 pixels. Keep those dimensions in sync with
SAMPLE_CAMERA in ../sampleEdit.ts. The committed video has SHA-256
76a6926f0050b6c2af4aafbdf9fc1494fba996d8afd4f92e08373d884b9f72ca.
Encoder versions and builds can produce different bytes.

To refresh the portrait still, choose Load the sample in the editor, keep Camera on
top and the default caption, then export the MP4 as sample-export.mp4. Use its actual
output so the example matches the current framing and typography.

    ffmpeg -ss 4.5 -i sample-export.mp4 -frames:v 1 -vf scale=540:960:flags=lanczos -quality 90 -y fill-camera-540.webp
