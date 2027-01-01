// A local file with the same name as a sample must still start with its entire picture.
export const demoFraming = new WeakMap<File, {mode: 'whole' | 'crop' | 'camera'; pan: number; credit: string}>();
