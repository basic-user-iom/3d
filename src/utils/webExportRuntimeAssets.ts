import threeModuleSource from '../../node_modules/three/build/three.module.js?raw'
import threeCoreSource from '../../node_modules/three/build/three.core.js?raw'
import orbitControlsSource from '../../node_modules/three/examples/jsm/controls/OrbitControls.js?raw'
import gltfLoaderSource from '../../node_modules/three/examples/jsm/loaders/GLTFLoader.js?raw'
import hdrLoaderSource from '../../node_modules/three/examples/jsm/loaders/HDRLoader.js?raw'
import rgbeLoaderSource from '../../node_modules/three/examples/jsm/loaders/RGBELoader.js?raw'
import groundedSkyboxSource from '../../node_modules/three/examples/jsm/objects/GroundedSkybox.js?raw'
import css3dRendererSource from '../../node_modules/three/examples/jsm/renderers/CSS3DRenderer.js?raw'
import bufferGeometryUtilsSource from '../../node_modules/three/examples/jsm/utils/BufferGeometryUtils.js?raw'
import meshoptSimplifierSource from '../../node_modules/meshoptimizer/meshopt_simplifier.module.js?raw'
import threeLicense from '../../node_modules/three/LICENSE?raw'
import meshoptimizerLicense from '../../node_modules/meshoptimizer/LICENSE.md?raw'
import { WEB_EXPORT_RUNTIME_VERSIONS } from './webExportRuntimeConfig'

export type WebExportRuntimeFiles = ReadonlyMap<string, string>

/** Exact installed runtime sources used by the generated standalone viewer. */
export function getBundledWebExportRuntimeFiles(): WebExportRuntimeFiles {
  return new Map([
    ['vendor/three/three.module.js', threeModuleSource],
    ['vendor/three/three.core.js', threeCoreSource],
    ['vendor/three/addons/controls/OrbitControls.js', orbitControlsSource],
    ['vendor/three/addons/loaders/GLTFLoader.js', gltfLoaderSource],
    ['vendor/three/addons/loaders/HDRLoader.js', hdrLoaderSource],
    ['vendor/three/addons/loaders/RGBELoader.js', rgbeLoaderSource],
    ['vendor/three/addons/objects/GroundedSkybox.js', groundedSkyboxSource],
    ['vendor/three/addons/renderers/CSS3DRenderer.js', css3dRendererSource],
    ['vendor/three/addons/utils/BufferGeometryUtils.js', bufferGeometryUtilsSource],
    ['vendor/meshoptimizer/meshopt_simplifier.module.js', meshoptSimplifierSource],
    [
      'vendor/THIRD_PARTY_LICENSES.txt',
      [
        `Three.js ${WEB_EXPORT_RUNTIME_VERSIONS.three}`,
        threeLicense.trim(),
        '',
        `meshoptimizer ${WEB_EXPORT_RUNTIME_VERSIONS.meshoptimizer}`,
        meshoptimizerLicense.trim(),
        ''
      ].join('\n')
    ]
  ])
}
