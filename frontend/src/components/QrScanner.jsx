// Reads a certificate QR code with the camera, or from a photo/screenshot, and returns its text.
// Uses jsQR (works in every browser); phones can also just scan with their camera app.
import jsQR from 'jsqr'
import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'

function decode(source, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(source, 0, 0, width, height)
  return jsQR(ctx.getImageData(0, 0, width, height).data, width, height)?.data ?? null
}

export default function QrScanner({ onResult }) {
  const videoRef = useRef(null)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState(null)

  // While scanning: read frames from the camera until a QR code is found
  useEffect(() => {
    if (!scanning) return undefined
    let stream
    let timer
    let stopped = false
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      .then((s) => {
        if (stopped) { s.getTracks().forEach((t) => t.stop()); return }
        stream = s
        videoRef.current.srcObject = s
        videoRef.current.play()
        timer = setInterval(() => {
          const v = videoRef.current
          if (!v || v.readyState < 2) return
          const text = decode(v, v.videoWidth, v.videoHeight)
          if (text) { setScanning(false); onResult(text) }
        }, 300)
      })
      .catch(() => { setError('Camera not available. Upload a photo of the QR code instead.'); setScanning(false) })
    return () => {
      stopped = true
      clearInterval(timer)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [scanning, onResult])

  const fromFile = (file) => {
    if (!file) return
    const img = new Image()
    img.onload = () => {
      const text = decode(img, img.naturalWidth, img.naturalHeight)
      URL.revokeObjectURL(img.src)
      if (text) { setError(null); onResult(text) } else setError('No QR code found in that image.')
    }
    img.src = URL.createObjectURL(file)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={scanning ? 'secondary' : 'primary'} onClick={() => { setError(null); setScanning(!scanning) }}>
          {scanning ? 'Stop camera' : 'Scan with camera'}
        </Button>
        <label className="inline-flex cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Upload QR image
          <input type="file" accept="image/*" className="hidden" onChange={(e) => fromFile(e.target.files[0])} />
        </label>
      </div>
      {scanning && <video ref={videoRef} muted playsInline className="w-full max-w-sm rounded-lg border border-slate-300 bg-black" />}
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  )
}
