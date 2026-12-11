import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'node_modules/**/*',
      'web/**/*',
      'src_native/**/*',
      'receipts/**/*',
      'bundle.js',
      'test_32.js',
      '*.exe',
      '*.zip'
    ]
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
