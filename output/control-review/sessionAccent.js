// These file-openable studies use the same hue range and saturation as the editor.
const sessionHue = Math.floor(Math.random() * 360)
document.documentElement.style.setProperty('--accent', 'hsl(' + sessionHue + ' 64% 45%)')
