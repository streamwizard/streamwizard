// What the app that bundles a picture makes of it. Next.js has the same for the apps.
declare module "*.jpg" {
  const image: { src: string; width: number; height: number };
  export default image;
}

declare module "*.gif" {
  const image: { src: string; width: number; height: number };
  export default image;
}
