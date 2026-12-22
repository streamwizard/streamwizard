# @repo/typescript-config

The `tsconfig.json` files our apps and packages build on, so they all follow the same rules.

## Which one to pick

- `base.json`: for most packages.
- `nextjs.json`: for Next.js apps.
- `react-library.json`: for packages with React components.

## Use it

In your app or package's `tsconfig.json`:

```json
{
  "extends": "@repo/typescript-config/base.json",
  "compilerOptions": {
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src"]
}
```
