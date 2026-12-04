<?xml version="1.0" encoding="UTF-8"?>
<!--
  DITAEditor PDF review highlight (Phase 24).

  `preprocessTopicXmlForPublish(xml, 'review-highlight')` (@dita/core) wraps pending Oxygen
  revisions, Oxygen comments and SME review notes in elements with a fixed `outputclass`:

    <ph outputclass="ditaeditor-oxy-insert">        inserted text
    <div outputclass="ditaeditor-oxy-insert-block"> inserted block content
    <ph outputclass="ditaeditor-oxy-delete">        deleted text
    <div outputclass="ditaeditor-oxy-delete-block"> deleted block content
    <ph outputclass="ditaeditor-oxy-comment">…      commented passage
    <ph outputclass="ditaeditor-oxy-comment-note">  the comment text itself
    <div outputclass="ditaeditor-oxy-comment-block">commented block
    <ph outputclass="ditaeditor-sme-note">          inline SME note
    <section outputclass="ditaeditor-sme-summary">  trailing SME summary
    <p outputclass="ditaeditor-sme-summary-item">   one summary line

  This module styles exactly those wrappers and nothing else. It is `xsl:include`d (never
  `xsl:import`ed) by `shared/xsl-base.xsl` for every themed PDF, and included directly by the
  minimal `cfg:fo/xsl/custom.xsl` that `vanilla` + `review-highlight` publishes get. That is why
  it must not read any pdf2 or theme global (`$de-*`, `$default-font-size`, …): those live outside
  this module's import chain in the vanilla case. All styling is therefore self-contained.

  Templates are declared for the unnamed mode *and* for pdf2's element modes
  (`topic.ph`, `topic.div`, `topic.section`, `topic.p`), because PDF2 dispatches element content
  through modes; `priority="10"` keeps them ahead of pdf2's `*[contains(@class, ' topic/ph ')]`
  patterns, which also default to priority 0.5.
-->
<xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
                xmlns:fo="http://www.w3.org/1999/XSL/Format"
                version="3.0"
                exclude-result-prefixes="#all">

  <!-- Inserted text: green tint + underline. -->
  <xsl:template name="de-review-insert-inline">
    <fo:inline background-color="#dcfce7"
               border-bottom="1.5pt solid #15803d"
               padding-start="1pt"
               padding-end="1pt">
      <xsl:apply-templates/>
    </fo:inline>
  </xsl:template>

  <!-- Deleted text: red tint + strikethrough. -->
  <xsl:template name="de-review-delete-inline">
    <fo:inline background-color="#fee2e2"
               color="#b91c1c"
               text-decoration="line-through"
               padding-start="1pt"
               padding-end="1pt">
      <xsl:apply-templates/>
    </fo:inline>
  </xsl:template>

  <!-- Commented passage: amber tint + dashed rule. -->
  <xsl:template name="de-review-comment-inline">
    <fo:inline background-color="#fef3c7"
               border-bottom="1pt dashed #b45309">
      <xsl:apply-templates/>
    </fo:inline>
  </xsl:template>

  <!-- Oxygen comment text: amber pill, italic. -->
  <xsl:template name="de-review-comment-note">
    <fo:inline color="#78350f"
               background-color="#fde68a"
               font-style="italic"
               font-size="8.5pt"
               padding-start="2pt"
               padding-end="2pt"
               space-start="3pt">
      <xsl:text>[</xsl:text>
      <xsl:apply-templates/>
      <xsl:text>]</xsl:text>
    </fo:inline>
  </xsl:template>

  <!-- SME review note: amber, italic, accent bar on the left. -->
  <xsl:template name="de-review-sme-note">
    <fo:inline color="#78350f"
               background-color="#fffbeb"
               border-left="2pt solid #b45309"
               font-style="italic"
               font-size="8.5pt"
               padding-start="3pt"
               padding-end="3pt"
               space-start="3pt">
      <xsl:text>SME </xsl:text>
      <xsl:apply-templates/>
    </fo:inline>
  </xsl:template>

  <!-- Block-level variants share one presentational shell. -->
  <xsl:template name="de-review-block">
    <xsl:param name="borderColor" select="'#b45309'"/>
    <xsl:param name="background" select="'#fffbeb'"/>
    <fo:block background-color="{$background}"
              border-left="3pt solid {$borderColor}"
              padding-start="6pt"
              padding-end="6pt"
              padding-top="3pt"
              padding-bottom="3pt"
              space-before="4pt"
              space-after="4pt">
      <xsl:apply-templates/>
    </fo:block>
  </xsl:template>

  <!-- ============================================================
       Inline wrappers (<ph>)
       ============================================================ -->

  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-insert']" priority="10">
    <xsl:call-template name="de-review-insert-inline"/>
  </xsl:template>
  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-insert']" mode="topic.ph" priority="10">
    <xsl:call-template name="de-review-insert-inline"/>
  </xsl:template>

  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-delete']" priority="10">
    <xsl:call-template name="de-review-delete-inline"/>
  </xsl:template>
  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-delete']" mode="topic.ph" priority="10">
    <xsl:call-template name="de-review-delete-inline"/>
  </xsl:template>

  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-comment']" priority="10">
    <xsl:call-template name="de-review-comment-inline"/>
  </xsl:template>
  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-comment']" mode="topic.ph" priority="10">
    <xsl:call-template name="de-review-comment-inline"/>
  </xsl:template>

  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-comment-note']" priority="10">
    <xsl:call-template name="de-review-comment-note"/>
  </xsl:template>
  <xsl:template match="ph[@outputclass = 'ditaeditor-oxy-comment-note']" mode="topic.ph" priority="10">
    <xsl:call-template name="de-review-comment-note"/>
  </xsl:template>

  <xsl:template match="ph[@outputclass = 'ditaeditor-sme-note']" priority="10">
    <xsl:call-template name="de-review-sme-note"/>
  </xsl:template>
  <xsl:template match="ph[@outputclass = 'ditaeditor-sme-note']" mode="topic.ph" priority="10">
    <xsl:call-template name="de-review-sme-note"/>
  </xsl:template>

  <!-- ============================================================
       Block wrappers (<div>, SME summary <section>, summary <p>)
       ============================================================ -->

  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-insert-block']" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#15803d'"/>
      <xsl:with-param name="background" select="'#dcfce7'"/>
    </xsl:call-template>
  </xsl:template>
  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-insert-block']"
                mode="topic.div" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#15803d'"/>
      <xsl:with-param name="background" select="'#dcfce7'"/>
    </xsl:call-template>
  </xsl:template>

  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-delete-block']" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b91c1c'"/>
      <xsl:with-param name="background" select="'#fee2e2'"/>
    </xsl:call-template>
  </xsl:template>
  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-delete-block']"
                mode="topic.div" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b91c1c'"/>
      <xsl:with-param name="background" select="'#fee2e2'"/>
    </xsl:call-template>
  </xsl:template>

  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-comment-block']" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b45309'"/>
      <xsl:with-param name="background" select="'#fef3c7'"/>
    </xsl:call-template>
  </xsl:template>
  <xsl:template match="div[@outputclass = 'ditaeditor-oxy-comment-block']"
                mode="topic.div" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b45309'"/>
      <xsl:with-param name="background" select="'#fef3c7'"/>
    </xsl:call-template>
  </xsl:template>

  <xsl:template match="section[@outputclass = 'ditaeditor-sme-summary']" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b45309'"/>
      <xsl:with-param name="background" select="'#fffbeb'"/>
    </xsl:call-template>
  </xsl:template>
  <xsl:template match="section[@outputclass = 'ditaeditor-sme-summary']"
                mode="topic.section" priority="10">
    <xsl:call-template name="de-review-block">
      <xsl:with-param name="borderColor" select="'#b45309'"/>
      <xsl:with-param name="background" select="'#fffbeb'"/>
    </xsl:call-template>
  </xsl:template>

  <xsl:template match="p[@outputclass = 'ditaeditor-sme-summary-item']" priority="10">
    <fo:block color="#78350f"
              font-size="9pt"
              start-indent="8pt"
              space-before="2pt"
              space-after="2pt">
      <xsl:text>• </xsl:text>
      <xsl:apply-templates/>
    </fo:block>
  </xsl:template>
  <xsl:template match="p[@outputclass = 'ditaeditor-sme-summary-item']"
                mode="topic.p" priority="10">
    <fo:block color="#78350f"
              font-size="9pt"
              start-indent="8pt"
              space-before="2pt"
              space-after="2pt">
      <xsl:text>• </xsl:text>
      <xsl:apply-templates/>
    </fo:block>
  </xsl:template>

</xsl:stylesheet>
