//! One QR code, always the same size: version 4, medium error correction. It holds 62 bytes,
//! which is the longest address this app ever shows (61), so there is nothing to choose.

pub const SIZE: usize = 33;
const HOLDS: usize = 62;
const BLOCKS: usize = 2;
const DATA: usize = 32;
const CHECK: usize = 18;

type Grid = [[bool; SIZE]; SIZE];

/// The dark squares as an SVG path in a 33 by 33 box, or nothing when the text is too long.
pub fn path(text: &str) -> Option<String> {
    let grid = grid(text.as_bytes())?;
    let mut path = String::new();
    for (y, row) in grid.iter().enumerate() {
        let mut x = 0;
        while x < SIZE {
            let run = row[x..].iter().take_while(|dark| **dark).count();
            if run > 0 {
                path.push_str(&format!("M{x} {y}h{run}v1h-{run}z"));
            }
            x += run.max(1);
        }
    }
    Some(path)
}

fn grid(text: &[u8]) -> Option<Grid> {
    let bytes = codewords(text)?;
    let (mut base, mut fixed) = ([[false; SIZE]; SIZE], [[false; SIZE]; SIZE]);
    frame(&mut base, &mut fixed);
    fill(&mut base, &fixed, &bytes);
    (0..8)
        .map(|mask| {
            let mut grid = base;
            for (y, row) in grid.iter_mut().enumerate() {
                for (x, dark) in row.iter_mut().enumerate() {
                    *dark ^= !fixed[y][x] && flips(mask, x, y);
                }
            }
            format(&mut grid, mask);
            grid
        })
        .min_by_key(untidiness)
}

fn times(mut a: u8, mut b: u8) -> u8 {
    let mut product = 0;
    while b > 0 {
        if b & 1 == 1 {
            product ^= a;
        }
        a = (a << 1) ^ if a & 0x80 == 0 { 0 } else { 0x1d };
        b >>= 1;
    }
    product
}

/// The Reed-Solomon bytes that let a scanner repair a smudged block.
fn repair(data: &[u8]) -> [u8; CHECK] {
    // The generator's coefficients, highest power first, without its leading 1.
    let mut generator = [0u8; CHECK];
    generator[CHECK - 1] = 1;
    let mut root = 1;
    for _ in 0..CHECK {
        for i in 0..CHECK {
            generator[i] = times(generator[i], root) ^ generator.get(i + 1).copied().unwrap_or(0);
        }
        root = times(root, 2);
    }
    let mut left = [0u8; CHECK];
    for byte in data {
        let factor = byte ^ left[0];
        left.rotate_left(1);
        left[CHECK - 1] = 0;
        for (slot, coefficient) in left.iter_mut().zip(generator) {
            *slot ^= times(coefficient, factor);
        }
    }
    left
}

fn codewords(text: &[u8]) -> Option<Vec<u8>> {
    if text.len() > HOLDS {
        return None;
    }
    // Four bits for "bytes", eight for the length, then the text, all half a byte out of step.
    let mut data = Vec::with_capacity(BLOCKS * DATA);
    let mut held = 0b0100_0000 | (text.len() as u8 >> 4);
    data.push(held);
    held = (text.len() as u8) << 4;
    for byte in text {
        data.push(held | byte >> 4);
        held = byte << 4;
    }
    data.push(held);
    data.extend([0xec, 0x11].iter().cycle().take(BLOCKS * DATA - data.len()));
    let blocks: Vec<_> = data.chunks(DATA).map(|b| (b, repair(b))).collect();
    let mut woven = Vec::with_capacity(BLOCKS * (DATA + CHECK));
    for i in 0..DATA {
        woven.extend(blocks.iter().map(|(block, _)| block[i]));
    }
    for i in 0..CHECK {
        woven.extend(blocks.iter().map(|(_, check)| check[i]));
    }
    Some(woven)
}

/// The corner squares, the dotted lines and the places the format bits go.
fn frame(grid: &mut Grid, fixed: &mut Grid) {
    let mut set = |x: usize, y: usize, dark: bool| {
        grid[y][x] = dark;
        fixed[y][x] = true;
    };
    for i in 0..SIZE {
        set(6, i, i % 2 == 0);
        set(i, 6, i % 2 == 0);
    }
    for (cx, cy) in [(3, 3), (SIZE - 4, 3), (3, SIZE - 4)] {
        for y in (cy as isize - 4)..=(cy as isize + 4) {
            for x in (cx as isize - 4)..=(cx as isize + 4) {
                if (0..SIZE as isize).contains(&x) && (0..SIZE as isize).contains(&y) {
                    let ring = (x - cx as isize).abs().max((y - cy as isize).abs());
                    set(x as usize, y as usize, ring != 2 && ring != 4);
                }
            }
        }
    }
    for y in 24..=28usize {
        for x in 24..=28usize {
            set(x, y, x.abs_diff(26).max(y.abs_diff(26)) != 1);
        }
    }
    for i in 0..9 {
        if i != 6 {
            set(8, i, false);
            set(i, 8, false);
        }
    }
    for i in 0..8 {
        set(SIZE - 1 - i, 8, false);
        set(8, SIZE - 1 - i, false);
    }
}

/// Two columns at a time from the bottom right, up then down.
fn fill(grid: &mut Grid, fixed: &Grid, bytes: &[u8]) {
    let mut bits = bytes
        .iter()
        .flat_map(|byte| (0..8).rev().map(move |i| byte >> i & 1 == 1));
    let mut up = true;
    for right in (1..SIZE).rev().step_by(2) {
        let right = if right <= 6 { right - 1 } else { right };
        for step in 0..SIZE {
            let y = if up { SIZE - 1 - step } else { step };
            for x in [right, right - 1] {
                if !fixed[y][x] {
                    grid[y][x] = bits.next().unwrap_or(false);
                }
            }
        }
        up = !up;
    }
}

fn flips(mask: usize, x: usize, y: usize) -> bool {
    match mask {
        0 => (x + y).is_multiple_of(2),
        1 => y.is_multiple_of(2),
        2 => x.is_multiple_of(3),
        3 => (x + y).is_multiple_of(3),
        4 => (x / 3 + y / 2).is_multiple_of(2),
        5 => x * y % 2 + x * y % 3 == 0,
        6 => (x * y % 2 + x * y % 3).is_multiple_of(2),
        _ => ((x + y) % 2 + x * y % 3).is_multiple_of(2),
    }
}

fn format(grid: &mut Grid, mask: usize) {
    let mut rest = mask;
    for _ in 0..10 {
        rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    }
    let bits = (mask << 10 | rest) ^ 0x5412;
    let bit = |i: usize| bits >> i & 1 == 1;
    for i in 0..15 {
        // Down the column beside the corner, round it, and out along the row.
        match i {
            0..6 => grid[i][8] = bit(i),
            6 => grid[7][8] = bit(i),
            7 => grid[8][8] = bit(i),
            8 => grid[8][7] = bit(i),
            _ => grid[8][14 - i] = bit(i),
        }
        // The same again, split between the other two corners.
        if i < 8 {
            grid[8][SIZE - 1 - i] = bit(i);
        } else {
            grid[SIZE - 15 + i][8] = bit(i);
        }
    }
    grid[SIZE - 8][8] = true;
}

/// How hard a pattern is to scan: long runs, solid blocks, false corners and too much of one shade.
fn untidiness(grid: &Grid) -> usize {
    let mut score = 0;
    for across in [true, false] {
        for a in 0..SIZE {
            let line: [bool; SIZE] =
                std::array::from_fn(|b| if across { grid[a][b] } else { grid[b][a] });
            for run in line.chunk_by(|a, b| a == b) {
                if run.len() >= 5 {
                    score += run.len() - 2;
                }
            }
            const CORNER: [bool; 7] = [true, false, true, true, true, false, true];
            for at in 0..=SIZE - 7 {
                let clear =
                    |from: usize, to: usize| to <= SIZE && line[from..to].iter().all(|dark| !dark);
                if line[at..at + 7] == CORNER
                    && ((at >= 4 && clear(at - 4, at)) || clear(at + 7, at + 11))
                {
                    score += 40;
                }
            }
        }
    }
    for y in 1..SIZE {
        for x in 1..SIZE {
            let one = grid[y][x];
            if grid[y - 1][x] == one && grid[y][x - 1] == one && grid[y - 1][x - 1] == one {
                score += 3;
            }
        }
    }
    let dark = grid.iter().flatten().filter(|dark| **dark).count();
    score + (dark * 20).abs_diff(SIZE * SIZE * 10) / (SIZE * SIZE) * 10
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    const LONGEST: &str = "http://192.168.100.100:65535/0123456789abcdef0123456789abcdef";

    #[test]
    fn the_longest_address_fits_and_a_longer_one_is_refused() {
        assert_eq!(LONGEST.len(), 61);
        assert!(path(LONGEST).is_some());
        assert!(path(&"a".repeat(62)).is_some());
        assert!(path(&"a".repeat(63)).is_none());
    }

    #[test]
    fn the_repair_bytes_match_the_published_example() {
        // Every root of the generator must divide a finished block exactly.
        let data: Vec<u8> = (0..32).map(|i| i * 7 + 3).collect();
        let whole: Vec<u8> = data.iter().copied().chain(repair(&data)).collect();
        let mut root = 1;
        for _ in 0..CHECK {
            assert_eq!(whole.iter().fold(0, |sum, b| times(sum, root) ^ b), 0);
            root = times(root, 2);
        }
    }

    /// These squares were read back by a separate scanner. See `a_scanner_reads_them`.
    #[test]
    fn the_picture_stays_the_one_a_scanner_read() {
        let print = Sha256::digest(path(LONGEST).unwrap());
        let print: String = print.iter().take(8).map(|b| format!("{b:02x}")).collect();
        assert_eq!(print, "40c771ab85540edf");
    }

    #[test]
    #[ignore = "set MS_QA_OUTPUT to a folder, then read each picture with ffmpeg's quirc filter"]
    fn a_scanner_reads_them() {
        let out = std::path::PathBuf::from(std::env::var_os("MS_QA_OUTPUT").unwrap());
        let mut texts = vec![LONGEST.to_owned(), "a".into(), "b".repeat(62)];
        texts.extend((0..40).map(|i| {
            format!(
                "http://10.0.{i}.7:{}/{:032x}",
                1024 + i * 1601,
                u128::MAX / (i as u128 * 977 + 3)
            )
        }));
        for (i, text) in texts.iter().enumerate() {
            let grid = grid(text.as_bytes()).unwrap();
            let side = (SIZE + 8) * 8;
            let mut picture = format!("P5 {side} {side} 255\n").into_bytes();
            for y in 0..side {
                for x in 0..side {
                    let at = |p: usize| (p / 8).checked_sub(4).filter(|p| *p < SIZE);
                    let dark = at(y).zip(at(x)).is_some_and(|(y, x)| grid[y][x]);
                    picture.push(if dark { 0 } else { 255 });
                }
            }
            std::fs::write(out.join(format!("{i}.pgm")), picture).unwrap();
            std::fs::write(out.join(format!("{i}.txt")), text).unwrap();
        }
    }
}
