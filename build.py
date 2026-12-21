# Inlines the engine, levels, creator and screenshot importer into one self-contained page: index.html
import os
H = os.path.dirname(os.path.abspath(__file__))
rd = lambda *p: open(os.path.join(H, *p), encoding='utf-8').read()
s = rd('src', 'app.html')
s = s.replace('/*ENGINE*/', rd('src', 'engine.js')).replace('/*LEVELS*/', rd('src', 'levels.js')).replace('<!--EDITOR-->', rd('src', 'editor.html'))
s = s.replace('/*I2M*/', rd('importer', 'detector.js')).replace('/*GLYPHS*/', rd('importer', 'glyphs.json'))
open(os.path.join(H, 'index.html'), 'w', encoding='utf-8').write(s)
print('wrote index.html', len(s), 'bytes')
