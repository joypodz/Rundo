const {activatePreview}=require('./preview.cjs');

exports.activate=context=>activatePreview(require('vscode'),context);
