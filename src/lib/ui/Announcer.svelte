<script lang="ts">
  import { announced } from './announce';
</script>

<!-- Always in the page and empty until text comes: a region added with its text may not be read. -->
<div class="announcer visually-hidden" role="status">{$announced.polite}</div>
<div class="announcer visually-hidden" role="alert">{$announced.assertive}</div>

<style>
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
