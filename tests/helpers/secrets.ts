/** Fake secrets, put together at run time so that this repository contains none. */
export const FAKE = {
  github: ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''),
  aws: ['AK', 'IA', 'Q3EGR7TZ5XNWPL2M'].join(''),
  stripe: ['sk', '_live_', '4eC39HqLyjWDarjtT1zdp7dc'].join(''),
  openai: ['sk', '-proj-', 'Zx81Yw72Vu63Ts54Rq45Po36'].join(''),
  privateKey: ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----'].join(''),
  connection: ['postgres://app:', 'S3cure-pw-77', '@db.example.invalid/app'].join(''),
  /** Belongs to the .env of the test projects. */
  envValue: ['zebra', 'Quartz', '42', 'moonlight'].join('-'),
};
