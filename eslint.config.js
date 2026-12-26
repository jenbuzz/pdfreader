import js from '@eslint/js';
import globals from 'globals';

export default [
    {
        ignores: ['dist/**', 'public/**'],
    },
    js.configs.recommended,
    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: globals.browser,
        },
        rules: {
            indent: ['error', 4, { SwitchCase: 1 }],
            'max-len': ['error', { code: 180 }],
        },
    },
];
