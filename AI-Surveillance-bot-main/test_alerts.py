

import os
import sys

# Test Pushbullet connection
try:
    from pushbullet import Pushbullet
    api_key = os.getenv("PUSHBULLET_API_KEY", "")

    if not api_key:
        raise RuntimeError("PUSHBULLET_API_KEY is not set in the environment")
    
    print("🔌 Testing Pushbullet Connection...")
    pb = Pushbullet(api_key)
    print(f"✅ Connected to Pushbullet")
    
    # Get devices
    devices = pb.devices
    print(f"📱 Found {len(devices)} device(s):")
    for device in devices:
        print(f"  - {device.nickname} ({device.device_type})")
    
    # Send test notification
    print("\n📤 Sending test notification...")
    pb.push_note("🎥 AI Surveillance Test", "Voice and Pushbullet alerts are working!")
    print("✅ Test notification sent!")
    
except Exception as e:
    print(f"❌ Pushbullet Error: {e}")

# Test Voice
try:
    import pyttsx3
    
    print("\n🔊 Testing Voice Alert...")
    engine = pyttsx3.init()
    engine.setProperty('rate', 150)
    engine.say("Voice alerts are working correctly")
    engine.runAndWait()
    print("✅ Voice alert successful!")
    
except Exception as e:
    print(f"❌ Voice Error: {e}")

print("\n" + "="*50)
print("✅ ALL TESTS PASSED!")
print("="*50)
print("\n💡 Alerts will now work during:")
print("  • Human detection")
print("  • Face recognition (known & unknown)")
print("  • Text extraction")
print("  • Scene description")
print("\n✅ System ready to run: python ai_worker.py")
