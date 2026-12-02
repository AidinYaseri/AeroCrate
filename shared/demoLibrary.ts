/**
 * Demo library. All artists and titles are FICTIONAL, made up for this app, so BPM/key
 * values never misrepresent real records. Clearly labeled "Demo" in the UI.
 *
 * Columns: artist | title | version | bpm | key | genre | subgenre | energy | duration |
 *          groove | vocals | percussion | bassline | mood | crates
 * Empty cells are intentionally missing data (to demonstrate flags).
 */
import { buildTrack, type TrackInput } from './normalize';
import type { Track } from './types';

const ROWS = `
Mango Telex|Night Shift Shuffle|Original Mix|128|8A|Tech House|Groovy|6|6:24|rolling,shuffling|vocal hook|shakers,claps|rolling|late-night|Friday Late
Coral Static|Payphone Romance|Extended Mix|128|9A|Tech House|Groovy|7|6:10|driving,funky|vocal hook|claps,crisp hats|funky|late-night,cheeky|Friday Late
Velvet Ferry|Basement Saints|Original Mix|127|8A|Tech House|Minimal|6|6:48|rolling,hypnotic|sparse vocals|shakers,crisp hats|rolling,sub|late-night,dark|Friday Late
Low Tide Social|Copper Wire|Original Mix|128|7A|Tech House|Groovy|7|6:02|rolling,chunky|chopped vocals|claps,shakers|rolling|late-night|Friday Late
Pocket Disco Club|Elbow Grease|Extended Mix|127|8B|Tech House|Jackin|6|5:55|jackin,funky|vocal hook|claps,cowbell|funky,slap|cheeky|Friday Late
Siren Sundae|Shake The Booth|Kerbside Remix|129|9A|Tech House|Peak|8|6:15|driving,chunky|chopped vocals|claps,open hats|rubbery|peak-time,euphoric|Friday Late
Kerbside|Late Bus Home|Original Mix|126|8A|Tech House|Groovy|5|6:36|rolling,laid-back|sparse vocals|shakers,congas|deep,rolling|late-night,warm|Friday Late;Warm-Up
Ola Brightwater|No Signal|Extended Mix|128|10A|Tech House|Groovy|7|6:20|rolling,driving|spoken word|crisp hats,claps|rolling,sub|late-night|Friday Late
Fennel & Fig|Vinyl Doctor|Original Mix|126|7A|Tech House|Groovy|6|6:05|funky,groovy|vocal hook|claps,shakers|funky|cheeky,warm|Friday Late
Mango Telex|Glass Elevator|Siren Sundae Remix|129|8A|Tech House|Peak|9|5:48|driving,chunky|vocal hook|claps,open hats|rubbery,rolling|peak-time,euphoric|Friday Late
Night Bloom Bureau|Hydraulics|Original Mix|130|11A|Tech House|Peak|9|5:40|driving|instrumental|open hats,claps|acid,rolling|peak-time,dark|Friday Late
Halcyon Rental|Bassment Theory|Extended Mix|128|8A|Tech House|Minimal|7|6:30|hypnotic,rolling|instrumental|crisp hats,minimal|sub,rolling|dark,late-night|Friday Late
Coral Static|Two Step Tuesday|Original Mix|125|6A|Tech House|Groovy|5|6:12|swung,groovy|sparse vocals|congas,shakers|walking|warm,late-night|Warm-Up
Ola Brightwater|Afterglow Tax|Dub Mix|127|9B|Tech House|Groovy|6|6:44|rolling,swung|instrumental|shakers,crisp hats|rolling|late-night,warm|Friday Late
Pocket Disco Club|Talk Funky To Me|Original Mix|124|5A|Funky House|Disco|6|6:00|funky,disco|full vocal|claps,bongos|slap,funky|cheeky,nostalgic|Funky Brunch
Bramble & Beam|Sequin Season|Extended Mix|124|4A|Funky House|Disco|6|6:18|disco,bouncy|diva vocal|claps,open hats|walking,funky|euphoric,nostalgic|Funky Brunch
The Spare Keys|Groove Is Overdue|Original Mix|123|5A|Funky House|Filter|5|5:42|funky,groovy|vocal hook|congas,claps|funky,slap|warm,cheeky|Funky Brunch;Warm-Up
Lulu Marchetti|Disco Receipt|Bramble & Beam Remix|125|6A|Funky House|Disco|7|6:04|disco,funky|diva vocal|claps,cowbell|slap,walking|euphoric,uplifting|Funky Brunch
Fennel & Fig|Mirrorball Tax Return|Original Mix|124|5B|Funky House|Filter|6|5:58|funky,bouncy|chopped vocals|claps,shakers|funky|cheeky,sunny|Funky Brunch
Kerbside|Saturday Strut|Extended Mix|125|7A|Funky House|Jackin|6|6:10|jackin,funky|vocal hook|claps,cowbell|funky,rubbery|cheeky|Funky Brunch;Friday Late
The Spare Keys|Gold Teeth Shuffle|Original Mix|122|4A|Funky House|Disco|5|6:26|disco,groovy|male vocal|bongos,claps|walking|warm,nostalgic|Funky Brunch;Warm-Up
Bramble & Beam|Roller Rink Rights|Lulu Marchetti Remix|126|7B|Funky House|Filter|7|5:50|bouncy,funky|vocal hook|claps,open hats|funky,slap|uplifting,euphoric|Funky Brunch
Lulu Marchetti|Brass Balcony|Original Mix|124|6B|Funky House|Disco|6|6:30|disco,swung|female vocal|congas,claps|walking|sunny,warm|Funky Brunch
Pocket Disco Club|Loose Change Groove|Edit|125||Funky House|Filter|6|5:30|funky|chopped vocals|claps|funky|cheeky|Funky Brunch
Palm Radio|Lagoon Postcard|Original Mix|110|9B|Tropical House|Island|4|4:12|laid-back,bouncy|female vocal|steel drums,marimba|plucky|sunny,beachy|Beach Bar
Sunset Laundry|Coconut Telegram|Extended Mix|112|10B|Tropical House|Island|4|4:40|bouncy|vocal hook|marimba,shakers|plucky,deep|beachy,sunny|Beach Bar
Tidepool Atlas|Hammock Theory|Original Mix|105|8B|Tropical House|Chill|3|4:25|laid-back|sparse vocals|steel drums|deep|chill,beachy|Beach Bar;Warm-Up
Palm Radio|Pineapple Static|Sunset Laundry Remix|115|11B|Tropical House|Island|5|4:50|bouncy,groovy|vocal hook|marimba,congas|plucky|sunny,uplifting|Beach Bar
Marisol Okafor|Salt In The Speakers|Original Mix|118|9A|Tropical House|Deep|5|5:20|groovy,laid-back|female vocal|shakers,congas|deep|warm,sexy|Beach Bar;Warm-Up
Tidepool Atlas|Flamingo Delay|Extended Mix|120|8A|Tropical House|Deep|5|5:35|groovy,swung|sparse vocals|marimba,shakers|deep,rolling|warm,late-night|Beach Bar;Warm-Up
Sunset Laundry|Glass Bottom Boat|Original Mix|108|7B|Tropical House|Chill|3|4:30|laid-back|instrumental|steel drums,marimba|plucky|chill,sunny|Beach Bar
Marisol Okafor|Undertow Lullaby|Palm Radio Remix|122|8A|Tropical House|Deep|5||groovy|female vocal|congas,shakers|deep|sexy,late-night|Beach Bar;Warm-Up
Velvet Ferry|Low Ceiling|Original Mix|124|8A|Tech House|Minimal|4|6:50|hypnotic,laid-back|instrumental|minimal,shakers|deep,sub|late-night,dark|Warm-Up
Halcyon Rental|Soft Launch|Original Mix|123|7A|Tech House|Deep|4|6:40|rolling,laid-back|sparse vocals|shakers|deep|warm|Warm-Up
Night Bloom Bureau|Fluorescent Saints|Extended Mix|129|10A|Tech House|Peak|8|6:00|driving,chunky|vocal hook|claps,open hats|rubbery|peak-time|Friday Late
Siren Sundae|Mouthful Of Bass|Original Mix|128|9B|Tech House|Jackin|8|5:52|jackin,driving|chopped vocals|cowbell,claps|rubbery,wobbly|peak-time,cheeky|Friday Late
Low Tide Social|Undercover Funk|Halcyon Rental Remix|127|6A|Tech House|Groovy|6|6:22|funky,rolling|vocal hook|congas,claps|funky,rolling|late-night,cheeky|Friday Late;Funky Brunch
Kerbside|Unlabelled Promo 04|||||Tech House||||||||Friday Late
Coral Static|Cloakroom Ticket|Original Mix|126|8B|Tech House|Groovy||6:00|groovy,shuffling|vocal hook|shakers|rolling|late-night|Friday Late
Ola Brightwater|Sunrise Clause|Extended Mix|122|9A|Funky House|Filter|4|6:15|groovy,laid-back|female vocal|congas,shakers|walking,funky|warm,sunny|Warm-Up;Funky Brunch
Mango Telex|Taxi Rank Gospel|Original Mix|127|9A|Tech House|Groovy|7|6:08|rolling,funky|full vocal|claps,shakers|funky,rolling|uplifting,late-night|Friday Late
Night Bloom Bureau|Last Orders|Original Mix|126|7A|Tech House|Deep|5|7:05|hypnotic,rolling|spoken word|shakers,minimal|deep,rolling|late-night,dark|Friday Late;Warm-Up
Fennel & Fig|Paper Lanterns|Original Mix|121|10B|Tropical House|Deep|4|5:10|groovy,bouncy|vocal hook|marimba,congas|plucky,deep|sunny,warm|Beach Bar;Warm-Up
Bramble & Beam|Hot Tub Accountant|Extended Mix|126|6A|Funky House|Jackin|7|5:45|jackin,funky|vocal hook|claps,cowbell|slap,funky|cheeky,euphoric|Funky Brunch
`;

const list = (s: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);

export function demoTrackInputs(): TrackInput[] {
  return ROWS.trim()
    .split('\n')
    .map((line, i) => {
      const c = line.split('|').map((x) => x.trim());
      return {
        id: `demo_${String(i + 1).padStart(2, '0')}`,
        artist: c[0],
        title: c[1],
        version: c[2],
        bpm: c[3] || null,
        key: c[4],
        genre: c[5],
        subgenre: c[6],
        energy: c[7] || null,
        duration: c[8] || null,
        tags: { groove: list(c[9]), vocals: list(c[10]), percussion: list(c[11]), bassline: list(c[12]), mood: list(c[13]) },
        crates: c[14] ? c[14].split(';') : [],
      };
    });
}

export function demoTracks(now = '2026-01-01T00:00:00.000Z'): Track[] {
  return demoTrackInputs().map((r) => buildTrack(r, 'demo', now));
}
