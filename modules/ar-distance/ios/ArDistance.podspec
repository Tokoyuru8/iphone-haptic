Pod::Spec.new do |s|
  s.name           = 'ArDistance'
  s.version        = '1.0.0'
  s.summary        = 'ARKit distance to shelf'
  s.description    = 'ARKit distance to shelf'
  s.license        = 'UNLICENSED'
  s.author         = 'iphone-haptic'
  s.homepage       = 'https://github.com/Tokoyuru8/iphone-haptic'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'ARKit', 'SceneKit', 'CoreImage'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
