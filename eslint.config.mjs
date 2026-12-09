import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'

export default [
  {ignores: ['dist/**', 'node_modules/**', 'test-results/**', 'playwright-report/**']},
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {files: ['src/**/*.ts', 'public/**/*.js'], languageOptions: {globals: {...globals.browser, ...globals.worker}}},
  {files: ['public/audio-clock.js'], languageOptions: {globals: {AudioWorkletProcessor: 'readonly', currentTime: 'readonly', registerProcessor: 'readonly'}}},
  {files: ['tests/**/*.mjs', '*.config.mjs'], languageOptions: {globals: globals.node}},
  {files: ['tests/**/*.spec.mjs'], languageOptions: {globals: globals.browser}}
]
