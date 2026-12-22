package org.hinoka.tpbus

import android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
import android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenPolicyTest {
    @Test fun phonesStayInPortraitWhicheverWayTheyAreHeld() {
        assertEquals(SCREEN_ORIENTATION_PORTRAIT, ScreenPolicy.orientation(1080, 2400, 420, 420)) // 411 dp
        assertEquals(SCREEN_ORIENTATION_PORTRAIT, ScreenPolicy.orientation(2400, 1080, 420, 420))
        assertEquals(SCREEN_ORIENTATION_PORTRAIT, ScreenPolicy.orientation(1080, 2400, 356, 420)) // the smallest Display size
        assertEquals(SCREEN_ORIENTATION_PORTRAIT, ScreenPolicy.orientation(904, 2316, 420, 420)) // a folded foldable's cover
    }

    @Test fun tabletsAndUnfoldedFoldablesRotate() {
        assertEquals(SCREEN_ORIENTATION_UNSPECIFIED, ScreenPolicy.orientation(1600, 2560, 320, 320)) // 800 dp
        assertEquals(SCREEN_ORIENTATION_UNSPECIFIED, ScreenPolicy.orientation(2208, 1840, 420, 420)) // 701 dp, unfolded
        assertEquals(SCREEN_ORIENTATION_UNSPECIFIED, ScreenPolicy.orientation(1200, 1920, 320, 320)) // 600 dp exactly
    }

    @Test fun aLargerDisplaySizeDoesNotMakeATabletAPhone() {
        assertEquals(SCREEN_ORIENTATION_UNSPECIFIED, ScreenPolicy.orientation(1200, 1920, 408, 320)) // 470 dp as set, 600 as built
    }

    @Test fun textZoomFollowsTheFontSizeSetting() {
        assertEquals(100, ScreenPolicy.textZoom(1f))
        assertEquals(115, ScreenPolicy.textZoom(1.15f))
        assertEquals(130, ScreenPolicy.textZoom(1.3f))
        assertEquals(200, ScreenPolicy.textZoom(2f))
    }
}
