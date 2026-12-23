import { applyStageCamera, calibrateCamera } from '@proj-airi/stage-shared/stage-world'
import { createPinia, setActivePinia } from 'pinia'
import { PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vueuse/core', async () => {
  const vue = await import('vue')
  return {
    useBroadcastChannel: vi.fn(() => ({
      post: vi.fn(),
      data: vue.ref(null),
    })),
  }
})

vi.mock('../stores/camera', async () => {
  const vue = await import('vue')
  return {
    DEFAULT_CAMERA_DISTANCE: 1,
    DEFAULT_CAMERA_FOV: 40,
    DEFAULT_CAMERA_POSITION: { x: 0, y: 0, z: -1 },
    useThreeCamera: vi.fn(() => ({
      cameraDistance: vue.ref(1),
      cameraFOV: vue.ref(40),
      cameraPosition: vue.ref({ x: 0, y: 0, z: -1 }),
    })),
  }
})

describe('useVRMEyeFocusFor', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('window', { devicePixelRatio: 1 })
    setActivePinia(createPinia())
  })

  /**
   * @example
   * expect(focus.value).toBe(defaultLookAt)
   */
  it('returns the default target when mouse mode has no tracking source', async () => {
    const { useVRMEyeFocusFor } = await import('./eye-tracking')
    const defaultLookAt = new Vector3(1, 2, 3)

    const focus = useVRMEyeFocusFor({
      cameraPosition: () => ({ x: 0, y: 0, z: -1 }),
      context: () => ({
        raycaster: new Raycaster(),
        camera: {
          near: 0.1,
        } as any,
        defaultLookAt,
      }),
      screenBoundingBox: () => ({ top: 0, left: 0, width: 100, height: 100 }),
      source: () => null,
      trackingMode: () => 'mouse',
    })

    expect(focus.value).toBe(defaultLookAt)
  })

  /**
   * @example
   * expect(raycaster.setFromCamera).toHaveBeenCalled()
   */
  it('uses the plain tracking source when mouse tracking is active', async () => {
    const { useVRMEyeFocusFor } = await import('./eye-tracking')

    const raycaster = {
      ray: {
        direction: new Vector3(0, 0, -1),
        origin: new Vector3(0, 0, 0),
      },
      setFromCamera: vi.fn(),
    }
    const focus = useVRMEyeFocusFor({
      cameraPosition: () => ({ x: 0, y: 0, z: -1 }),
      context: () => ({
        raycaster: raycaster as unknown as Raycaster,
        camera: {
          near: 0.1,
        } as any,
        defaultLookAt: new Vector3(1, 2, 3),
      }),
      screenBoundingBox: () => ({ top: 0, left: 0, width: 100, height: 100 }),
      source: () => ({ x: 50, y: 50 }),
      trackingMode: () => 'mouse',
    })

    expect(focus.value).toEqual(new Vector3(0, 0, -0.8))
    expect(raycaster.setFromCamera).toHaveBeenCalled()
  })

  it('aims the desktop stage cursor along the viewer\'s line of sight, as the perspective stage camera did', async () => {
    const { useVRMEyeFocusFor } = await import('./eye-tracking')
    const calibration = calibrateCamera({ workArea: { width: 1920, height: 1080 }, modelHeight: 1.6, characterHeightDip: 560, floorRowDip: 1072 })
    // The stage camera before it drew orthographically: a perspective lens at the eye with the work area on z = 0.
    const { left, right, top, bottom, near, far } = calibration.frustum
    const scale = near / calibration.position.z
    const perspective = new PerspectiveCamera()
    perspective.position.set(calibration.position.x, calibration.position.y, calibration.position.z)
    perspective.near = near
    perspective.projectionMatrix.makePerspective(left * scale, right * scale, top * scale, bottom * scale, near, far)
    perspective.projectionMatrixInverse.copy(perspective.projectionMatrix).invert()
    perspective.updateMatrixWorld(true)

    const stageCamera = new PerspectiveCamera()
    applyStageCamera(stageCamera, calibration)

    for (const source of [{ x: 300, y: 300 }, { x: 1600, y: 200 }, { x: 960, y: 1000 }]) {
      const focusThrough = (camera: PerspectiveCamera, stage?: typeof calibration) => useVRMEyeFocusFor({
        cameraPosition: () => calibration.position,
        context: () => ({ raycaster: new Raycaster(), camera, defaultLookAt: new Vector3(), calibration: stage }),
        screenBoundingBox: () => ({ top: 0, left: 0, width: 1920, height: 1080 }),
        source: () => source,
        trackingMode: () => 'mouse',
      }).value!
      const stage = focusThrough(stageCamera, calibration)
      const before = focusThrough(perspective)
      expect(stage.x).toBeCloseTo(before.x, 9)
      expect(stage.y).toBeCloseTo(before.y, 9)
      expect(stage.z).toBeCloseTo(before.z, 9)
    }
  })

  it('aims camera tracking at the viewer the desktop stage draws for, and at the stored camera in the window', async () => {
    const { useVRMEyeFocusFor } = await import('./eye-tracking')
    const calibration = calibrateCamera({ workArea: { width: 1920, height: 1080 }, modelHeight: 1.6, characterHeightDip: 560, floorRowDip: 1072 })
    const focusOn = (stage?: typeof calibration) => useVRMEyeFocusFor({
      // The window's camera stands in front of its model at -Z and stays stored while the stage shows.
      cameraPosition: () => ({ x: 0.1, y: 1.4, z: -2 }),
      context: () => ({ raycaster: new Raycaster(), camera: new PerspectiveCamera(), defaultLookAt: new Vector3(0, 1.4, -100), calibration: stage }),
      screenBoundingBox: () => ({ top: 0, left: 0, width: 1920, height: 1080 }),
      source: () => null,
      trackingMode: () => 'camera',
    }).value

    const stageCamera = new PerspectiveCamera()
    applyStageCamera(stageCamera, calibration)
    expect(focusOn(calibration)).toEqual(stageCamera.position)
    expect(focusOn()).toEqual(new Vector3(0.1, 1.4, -2))
  })

  it('has no target on the desktop stage and the fixed default in the window when nothing holds her gaze', async () => {
    const { useVRMEyeFocusFor } = await import('./eye-tracking')
    const calibration = calibrateCamera({ workArea: { width: 1920, height: 1080 }, modelHeight: 1.6, characterHeightDip: 560, floorRowDip: 1072 })
    const defaultLookAt = new Vector3(0, 1.4, -100)
    const focusOn = (trackingMode: 'none' | 'mouse', source: { x: number, y: number } | null, stage?: typeof calibration) => useVRMEyeFocusFor({
      cameraPosition: () => ({ x: 0, y: 1.4, z: -2 }),
      context: () => ({ raycaster: new Raycaster(), camera: new PerspectiveCamera(), defaultLookAt, calibration: stage }),
      screenBoundingBox: () => ({ top: 0, left: 0, width: 1920, height: 1080 }),
      source: () => source,
      trackingMode: () => trackingMode,
    }).value

    expect(focusOn('none', { x: 300, y: 300 }, calibration)).toBeNull()
    expect(focusOn('mouse', null, calibration)).toBeNull()
    expect(focusOn('none', { x: 300, y: 300 })).toBe(defaultLookAt)
  })
})
