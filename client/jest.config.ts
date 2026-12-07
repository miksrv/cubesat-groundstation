import type { Config } from 'jest'

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: ['@testing-library/jest-dom'],
  moduleNameMapper: {
    // The build-time source swap. Tests always take the live half and then
    // install a fake over it — see src/test-source.ts.
    '^#active-source$': '<rootDir>/src/features/telemetry/sources/active.live.ts',
    '\\.module\\.scss$': 'identity-obj-proxy',
    '\\.scss$': 'identity-obj-proxy',
    '^simple-react-ui-kit$': '<rootDir>/src/__mocks__/simple-react-ui-kit.tsx',
    '^simple-react-ui-kit/dist/.*$': 'identity-obj-proxy',
    '^react-leaflet$': '<rootDir>/src/__mocks__/react-leaflet.tsx',
    '^leaflet$': '<rootDir>/src/__mocks__/leaflet.ts',
    '^leaflet/dist/leaflet.css$': 'identity-obj-proxy',
    '^@react-three/fiber$': '<rootDir>/src/__mocks__/react-three-fiber.tsx',
    '^@react-three/drei$': '<rootDir>/src/__mocks__/react-three-drei.tsx',
    '\\.(jpg|jpeg|png|gif|svg)$': '<rootDir>/src/__mocks__/fileMock.ts',
    // three is ESM-only from 0.186: its CommonJS entry is now a require(esm)
    // shim that jest's module runtime cannot load. Point at the ES module and
    // let the transform below compile it, rather than pinning an old three.
    '^three$': '<rootDir>/node_modules/three/build/three.module.js',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: './tsconfig.test.json' }],
    // Only three's own ES modules: transpiled, never type-checked.
    '^.+/node_modules/three/.+\\.js$': [
      'ts-jest',
      { tsconfig: { allowJs: true, module: 'CommonJS', target: 'ES2020' }, isolatedModules: true },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!three/)'],
  testMatch: ['**/*.test.tsx', '**/*.test.ts'],
  moduleDirectories: ['node_modules', 'src'],
}

export default config
