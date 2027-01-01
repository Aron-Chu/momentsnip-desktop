// Eight-second excerpts, public domain or Creative Commons. Credits and sources are in the adjacent MEDIA-NOTICE.txt.
import { bundledVideo } from '../api/transport';
import coast from './media/coast-960.webp?url';
import coastVideo from './media/coast.mp4?url';
import galaxy from './media/galaxy-960.webp?url';
import galaxyVideo from './media/galaxy.mp4?url';
import lava from './media/lava-960.webp?url';
import lavaVideo from './media/lava.mp4?url';
import exampleStill from './media/otter-960.webp?url';
import otterVideo from './media/otter.mp4?url';
import salmon from './media/salmon-960.webp?url';
import salmonVideo from './media/salmon.mp4?url';

export { exampleStill };
// The v2 editSource id is a hint for the resume button. Verify the fetched bytes
// again before opening. Never assume a file called "Sea otter.mp4" is our sample.
export const exampleId = '1528396-1d7f1f365373beb9d86a98ab486ede082df0e5710c3f6e243216e70e37458ddd';

const load = (film: string, name: string) => async (signal: AbortSignal): Promise<File> => {
  const res = await bundledVideo(film, signal);
  if (!res.ok || !res.headers.get('content-type')?.startsWith('video/mp4')) throw new Error();
  return new File([await res.blob()], `${name}.mp4`, { type: 'video/mp4', lastModified: 0 });
};
export const loadExample = load(otterVideo, 'Sea otter');

const clip = (id: string, name: string, still: string, film: string, focus: number, by: string, source: string) => ({ id, name, still, film, focus, by, source, load: load(film, name) });
/** In the order the start screen shows them. */
export const examples = [
  clip('677951-456723d9dd66ac091695736793494760afae93540eceaa57d5deeea6e06e3f1f', 'Lava', lava, lavaVideo, 0.46, 'USGS', 'https://www.usgs.gov/media/videos/march-26-2025-kilauea-episode-15-lava-fountains-video'),
  clip('1520373-87354a26b4f44dca3ceab00aa513fbbbe3b7d4b0d1da6135b3c306d791132a59', 'Coast', coast, coastVideo, 0.3, 'USGS', 'https://www.usgs.gov/media/videos/california-coastal-surveys-b-roll-aerial-footage'),
  clip('1278127-1a3a0cd8d869932cb4c77b2c17079391d2cfce7be16d72f3384b567cd96a081c', 'Milky Way', galaxy, galaxyVideo, 0.62, 'ESO/C. Malin, CC BY 4.0', 'https://www.eso.org/public/videos/uhd-cm-vlt2014-2/'),
  clip('1094708-00858bc742a38be555e7fb35bb090180937cf4f26c75f6aabe592b1d61f2cb28', 'Salmon', salmon, salmonVideo, 0.5, 'USGS', 'https://www.usgs.gov/media/videos/drano-lake-sockeye-salmon'),
  clip(exampleId, 'Sea otter', exampleStill, otterVideo, 0.6, 'USGS', 'https://www.usgs.gov/media/videos/sea-otter-b-roll'),
];
